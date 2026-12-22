import type { DirEntry } from '@factorai/types';
import { Button, cn } from '@factorai/ui';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { Folder, CornerDownRight } from 'lucide-react';
import {
	useId,
	useState,
	useLayoutEffect,
	useRef,
	type KeyboardEvent,
	type RefObject,
	type SyntheticEvent,
} from 'react';
import { FileIcon } from '@components/files/FileIcon';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';
import { reasonOf } from '@lib/errors';
import { useChatStore } from '@store/chatStore';

// Walk only names returned by the tree. Never turn free-form prompt text
// into an arbitrary list_dir call, even for an absolute path or a symlink.
async function directory(client: QueryClient, root: string, prefix: string) {
	let path = root;
	for (const segment of [...prefix.split('/').filter(Boolean), null]) {
		const listing = await client.fetchQuery({
			queryKey: queryKeys.dir(path),
			queryFn: () => cmd.listDir(path, root),
			staleTime: 15_000,
			retry: false,
		});
		if (segment === null) return listing.entries.filter((e) => !e.symlinkOutsideRoot);
		const child = listing.entries.find(
			(e) => e.isDir && !e.symlinkOutsideRoot && e.name === segment,
		);
		if (!child) return [];
		path = child.path;
	}
	return [];
}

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
	const token = lookup ? text.slice(lookup.start + 1, lookup.end) : '';
	const prefix = token.slice(0, token.lastIndexOf('/') + 1);
	const filter = token.slice(prefix.length).toLowerCase();
	const client = useQueryClient();
	const listing = useQuery({
		queryKey: ['chat-files', root, prefix],
		queryFn: () => directory(client, root ?? '', prefix),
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
	const current = useRef<HTMLButtonElement>(null);
	useLayoutEffect(() => current.current?.scrollIntoView({ block: 'nearest' }), [selected]);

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
			store.edit(sessionId, {
				text: text.slice(0, lookup.start) + replacement + text.slice(lookup.end),
			});
			setLookup(descend ? { start: lookup.start, end, index: 0 } : null);
			requestAnimationFrame(() => field.current?.setSelectionRange(end, end));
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
			<div className="absolute bottom-full left-0 z-10 mb-2 w-full max-w-sm overflow-hidden rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md">
				<div className="flex items-center justify-between gap-2 px-2 py-1 text-xs text-muted-foreground">
					<span className="truncate">{prefix || 'Project files'}</span>
					<span className="shrink-0">Tab to browse · Enter to attach</span>
				</div>
				<div className="max-h-44 overflow-y-auto" id={id} role="listbox" aria-label="Project files">
					{options.map((entry, i) => (
						<Button
							key={entry.path}
							variant="ghost"
							size="sm"
							role="option"
							aria-selected={entry === selected}
							id={`${id}-${i}`}
							ref={entry === selected ? current : null}
							tabIndex={-1}
							className={cn(
								'flex w-full justify-start gap-2 rounded-sm px-2 font-normal',
								entry === selected && 'bg-secondary',
							)}
							onMouseDown={(e) => e.preventDefault()}
							onClick={() => choose(entry, false)}
						>
							{entry.isDir ? <Folder /> : <FileIcon fileName={entry.name} />}
							<span className="truncate">{entry.name}</span>
							{entry.isDir && (
								<CornerDownRight className="ml-auto text-muted-foreground" aria-hidden />
							)}
						</Button>
					))}
					{!options.length && (
						<p className="px-2 py-1.5 text-xs text-muted-foreground">
							{listing.isPending
								? 'Looking up files…'
								: listing.isError
									? 'Cannot read this folder'
									: 'No matches. Escape keeps the text.'}
						</p>
					)}
				</div>
			</div>
		),
	};
}
