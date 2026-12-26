import type { AgentId, SessionSummary, Skill, SkillSource } from '@factorai/types';
import { useQuery } from '@tanstack/react-query';
import { useId, useState, type KeyboardEvent, type RefObject, type SyntheticEvent } from 'react';
import { SuggestionMenu, SuggestionNote, SuggestionOption } from './SuggestionMenu';
import { useCaret } from './useCaret';
import { reasonOf } from '@lib/errors';
import { queryKeys } from '@lib/queryKeys';
import { callsSkill, insertSkill, matchSkills, skillTokenAt } from '@lib/skills';
import { cmd } from '@lib/tauri';
import { useChatStore } from '@store/chatStore';

const sourceLabel: Record<SkillSource, string | null> = {
	project: 'Project',
	user: 'User',
	plugin: 'Plugin',
	synced: 'claude.ai',
	bundled: 'Built in',
	other: null,
};

interface Lookup {
	start: number;
	end: number;
	/** Null until an arrow moves it. */
	index: number | null;
}

interface Options {
	sessionId: string;
	session?: SessionSummary;
	agent: AgentId | null;
	/** A stopped session has no agent to ask. */
	running: boolean;
	field: RefObject<HTMLTextAreaElement | null>;
	text: string;
}

/** Completes a skill's name in the composer (F3, ADR-0107). */
export function useSkillSuggestions({ sessionId, session, agent, running, field, text }: Options) {
	const id = useId();
	const [lookup, setLookup] = useState<Lookup | null>(null);
	const placeCaret = useCaret(field);
	const listing = useQuery({
		queryKey: queryKeys.skills(agent, sessionId, session),
		queryFn: () => cmd.listSkills(sessionId),
		enabled: !!lookup && running,
		staleTime: 60_000,
		gcTime: 30 * 60_000,
		retry: false,
	});
	const token = lookup ? text.slice(lookup.start, lookup.end) : '';
	const { skills, leads } = matchSkills(listing.data ?? [], token, agent);
	const index = lookup?.index ?? (leads ? 0 : -1);
	const selected: Skill | undefined = skills[index];

	function close() {
		setLookup(null);
	}
	function onChange(el: HTMLTextAreaElement) {
		const found = skillTokenAt(el.value, el.selectionStart, agent);
		setLookup(found && { start: found.start, end: found.end, index: null });
	}
	function onSelect(e: SyntheticEvent<HTMLTextAreaElement>) {
		const { selectionStart, selectionEnd } = e.currentTarget;
		if (lookup && (selectionStart !== lookup.end || selectionEnd !== lookup.end)) close();
	}
	function choose(skill: Skill) {
		if (!lookup) return;
		const next = insertSkill(text, lookup, skill, agent);
		placeCaret(next.caret);
		useChatStore.getState().edit(sessionId, { text: next.text });
		close();
	}

	/** True when the key was the list's. Everything else is the message's: with
	 *  nothing to insert, Enter sends what was typed. */
	function handleKey(e: KeyboardEvent<HTMLTextAreaElement>) {
		if (!lookup) return false;
		if (e.key === 'Enter' && (!selected || callsSkill(token, selected, agent))) {
			// Sending empties the field, and an empty lookup would match every skill.
			close();
			return false;
		}
		if (!menu) return false;
		if (e.key === 'Escape') {
			e.stopPropagation();
			e.preventDefault();
			close();
			return true;
		}
		if (!skills.length) return false;
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			const last = skills.length - 1;
			const next = e.key === 'ArrowDown' ? index + 1 : index - 1;
			setLookup({ ...lookup, index: next > last ? 0 : next < 0 ? last : next });
			return true;
		}
		const target = e.key === 'Tab' ? (selected ?? skills[0]) : selected;
		if (!target || (e.key !== 'Tab' && e.key !== 'Enter')) return false;
		e.preventDefault();
		if (!e.repeat) choose(target);
		return true;
	}

	const note = listing.isFetching
		? 'Looking up skills…'
		: listing.isError
			? `Cannot list skills. ${reasonOf(listing.error)}`
			: null;
	const menu =
		lookup && (skills.length > 0 || (!listing.data && note)) ? (
			<SuggestionMenu
				id={id}
				label="Skills"
				hint={selected ? 'Enter to insert' : skills.length ? 'Tab to insert' : undefined}
				className="max-w-xl"
				// Six rows and a half: the cut one says there is more.
				listClassName="max-h-[min(17.875rem,40vh)]"
			>
				{skills.map((skill, i) => (
					<SuggestionOption
						key={skill.name}
						id={`${id}-${i}`}
						selected={i === index}
						className="h-auto flex-col items-stretch gap-0 py-1 text-left"
						onChoose={() => choose(skill)}
					>
						<span className="flex min-w-0 items-baseline gap-2">
							<span className="truncate font-medium">{skill.name}</span>
							{skill.argumentHint && (
								<span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
									{skill.argumentHint}
								</span>
							)}
							<span className="ml-auto shrink-0 text-xs text-muted-foreground">
								{sourceLabel[skill.source]}
							</span>
						</span>
						<span
							className="truncate text-xs text-muted-foreground"
							title={skill.description.replace(/\s+/g, ' ')}
						>
							{skill.description}
						</span>
					</SuggestionOption>
				))}
				{!skills.length && <SuggestionNote>{note}</SuggestionNote>}
			</SuggestionMenu>
		) : null;

	return {
		close,
		onSelect,
		onChange,
		handleKey,
		aria: menu
			? {
					'aria-autocomplete': 'list' as const,
					'aria-controls': id,
					'aria-activedescendant': selected ? `${id}-${index}` : undefined,
				}
			: {},
		menu,
	};
}
