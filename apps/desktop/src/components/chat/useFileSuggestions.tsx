import type { DirEntry } from '@factorai/types';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Folder, CornerDownRight } from 'lucide-react';
import { useId, useState, type KeyboardEvent, type RefObject, type SyntheticEvent } from 'react';
import { FileIcon } from '@components/files/FileIcon';
import { chatDirectory } from './chatDirectory';
import { SuggestionMenu, SuggestionNote, SuggestionOption } from './SuggestionMenu';
import { useCaret } from './useCaret';
import { reasonOf } from '@lib/errors';
import { useChatStore } from '@store/chatStore';

interface Lookup {
	start: number;
	end: number;
	index: number;
}

export function useFileSuggestions(
	sessionId: string,
	root: string | null,
	field: RefObject<HTMLTextAreaElement | null>,
	text: string,
) {
	const id = useId();
	const [lookup, setLookup] = useState<Lookup | null>(null);
	const placeCaret = useCaret(field);
	const token = lookup ? text.slice(lookup.start + 1, lookup.end) : '';
	const prefix = token.slice(0, token.lastIndexOf('/') + 1);
	const filter = token.slice(prefix.length).toLowerCase();
	const client = useQueryClient();
	const listing = useQuery({
		queryKey: ['chat-files', root, prefix],
		queryFn: () => chatDirectory(client, root ?? '', prefix),
		enabled: !!lookup && !!root,
		retry: false,
		gcTime: 0,
	});
	const options = (listing.data ?? [])
		.filter((e) => e.name.toLowerCase().includes(filter))
		.sort(
			(a, b) =>
				Number(b.name.toLowerCase().startsWith(filter)) -
				Number(a.name.toLowerCase().startsWith(filter)),
		)
		.slice(0, 30);
	const selected = options[lookup?.index ?? 0];

	function close() {
		setLookup(null);
	}
	function onChange(el: HTMLTextAreaElement) {
		const end = el.selectionStart;
		const before = el.value.slice(0, end);
		const start = before.lastIndexOf('@');
		if (
			!root ||
			start < 0 ||
			(start && !/\s/.test(before[start - 1])) ||
			/\s/.test(
				before.slice(before.lastIndexOf('/') > start ? before.lastIndexOf('/') + 1 : start),
			) ||
			(end < el.value.length && !/\s/.test(el.value[end])) ||
			before.slice(start).includes('\n') ||
			// A later word that starts with `/` is a skill or another path.
			/\s\//.test(before.slice(start)) ||
			before.slice(start).split('/').length > 24
		)
			return close();
		setLookup({ start, end, index: 0 });
	}
	function onSelect(e: SyntheticEvent<HTMLTextAreaElement>) {
		if (
			lookup &&
			(e.currentTarget.selectionStart !== lookup.end || e.currentTarget.selectionEnd !== lookup.end)
		)
			close();
	}

	function choose(entry: DirEntry, descend: boolean) {
		if (!lookup) return;
		const store = useChatStore.getState();
		const replacement = descend ? `@${prefix}${entry.name}/` : '';
		const end = lookup.start + replacement.length;
		try {
			if (!descend) store.attach(sessionId, [{ path: entry.path }]);
			placeCaret(end);
			store.edit(sessionId, {
				text: text.slice(0, lookup.start) + replacement + text.slice(lookup.end),
			});
			setLookup(descend ? { start: lookup.start, end, index: 0 } : null);
		} catch (error) {
			store.edit(sessionId, { error: reasonOf(error) });
			close();
		}
	}

	function handleKey(e: KeyboardEvent<HTMLTextAreaElement>) {
		if (!lookup) return false;
		if (e.key === 'Escape') {
			e.stopPropagation();
			e.preventDefault();
			close();
		} else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			const count = options.length || 1;
			setLookup({
				...lookup,
				index: (lookup.index + (e.key === 'ArrowDown' ? 1 : -1) + count) % count,
			});
		} else if (e.key === 'Enter' || (e.key === 'Tab' && selected)) {
			e.preventDefault();
			if (selected && !e.repeat) choose(selected, e.key === 'Tab' && selected.isDir);
		} else return false;
		return true;
	}

	return {
		close,
		onSelect,
		onChange,
		handleKey,
		aria: lookup
			? {
					'aria-autocomplete': 'list' as const,
					'aria-controls': id,
					'aria-activedescendant': selected ? `${id}-${lookup.index}` : undefined,
				}
			: {},
		menu: lookup && (
			<SuggestionMenu
				id={id}
				label="Project files"
				title={prefix || undefined}
				hint="Tab to browse · Enter to attach"
				className="max-w-sm"
			>
				{options.map((entry, i) => (
					<SuggestionOption
						key={entry.path}
						id={`${id}-${i}`}
						selected={entry === selected}
						onChoose={() => choose(entry, false)}
					>
						{entry.isDir ? <Folder /> : <FileIcon fileName={entry.name} />}
						<span className="truncate">{entry.name}</span>
						{entry.isDir && (
							<CornerDownRight className="ml-auto text-muted-foreground" aria-hidden />
						)}
					</SuggestionOption>
				))}
				{!options.length && (
					<SuggestionNote>
						{listing.isPending
							? 'Looking up files…'
							: listing.isError
								? 'Cannot read this folder'
								: 'No matches. Escape keeps the text.'}
					</SuggestionNote>
				)}
			</SuggestionMenu>
		),
	};
}
