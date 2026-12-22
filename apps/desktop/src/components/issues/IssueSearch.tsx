import type { Issue, Tracker } from '@factorai/types';
import { Input } from '@factorai/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Check, Plus } from 'lucide-react';
import { type KeyboardEvent, useEffect, useState } from 'react';
import { IssueLine } from '@components/issues/IssueState';
import { formatError } from '@lib/errors';
import { shownKey, TRACKER_NAME, TRACKER_TERMS } from '@lib/issues';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';

/** How long typing must pause before the tracker is asked. */
const SEARCH_DEBOUNCE_MS = 250;

const optionId = (issue: Issue) => `issue-option-${issue.id}`;

/**
 * The field that links an issue (F34), and what it finds in place of the cards.
 *
 * Empty, it offers open issues, yours first or yours alone (ADR-0095); a key, a
 * number or a URL finds that issue; anything else searches. A combobox: the arrows move and Enter
 * links, and the focus never leaves the field, so several can be linked in a row.
 */
export function IssueSearch({
	projectId,
	tracker,
	repository,
	open,
	onOpen,
	linkedIds,
	onLink,
}: {
	projectId: string;
	tracker: Tracker;
	repository: string | null;
	open: boolean;
	onOpen: (open: boolean) => void;
	linkedIds: ReadonlySet<string>;
	onLink: (issue: Issue) => void;
}) {
	const [text, setText] = useState('');
	const [asked, setAsked] = useState('');
	const [active, setActive] = useState(0);
	useEffect(() => {
		const timer = setTimeout(() => setAsked(text.trim()), SEARCH_DEBOUNCE_MS);
		return () => clearTimeout(timer);
	}, [text]);

	const search = useQuery({
		queryKey: queryKeys.issueSearch(projectId, { tracker, repository }, asked),
		queryFn: () => cmd.searchIssues(projectId, asked),
		enabled: open,
		// A failure is an answer too, and one not to keep.
		staleTime: (query) => (query.state.data?.state === 'connected' ? 30_000 : 0),
		placeholderData: keepPreviousData,
		retry: false,
	});
	const issues = search.data?.issues ?? [];
	const at = Math.min(active, issues.length - 1);
	const waiting = search.isPending || search.isPlaceholderData || asked !== text.trim();
	const said = search.error ? formatError(search.error) : search.data?.message;

	const asking = `Asking ${TRACKER_NAME[tracker]}…`;
	const nothing = waiting ? asking : asked === '' ? 'No open issue.' : 'No issue found.';

	function close() {
		setText('');
		setAsked('');
		setActive(0);
		onOpen(false);
	}

	function onKeyDown(e: KeyboardEvent) {
		if (e.key === 'Escape' && open) {
			e.preventDefault();
			close();
		} else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			if (!open) return onOpen(true);
			const step = e.key === 'ArrowDown' ? 1 : -1;
			const next = Math.max(0, Math.min(issues.length - 1, at + step));
			setActive(next);
			// The focus stays here, so nothing else brings the row into view.
			const row = issues[next] && document.getElementById(optionId(issues[next]));
			row?.scrollIntoView({ block: 'nearest' });
		} else if (e.key === 'Enter' && open && !waiting) {
			const issue = issues[at];
			if (issue && !linkedIds.has(issue.id)) onLink(issue);
		}
	}

	return (
		<div className="py-1 pl-2">
			<Input
				role="combobox"
				aria-label="Link an issue"
				aria-expanded={open}
				aria-controls="issue-results"
				aria-autocomplete="list"
				aria-activedescendant={open && issues[at] ? optionId(issues[at]) : undefined}
				data-testid="issue-search"
				placeholder={TRACKER_TERMS[tracker].placeholder}
				spellCheck={false}
				autoComplete="off"
				className="px-2"
				value={text}
				onChange={(e) => {
					setText(e.target.value);
					setActive(0);
					onOpen(true);
				}}
				onFocus={() => onOpen(true)}
				onClick={() => onOpen(true)}
				// Another window taking the focus blurs the field too, and leaves it
				// the active element. What was typed stays for the way back.
				onBlur={(e) => {
					if (document.activeElement !== e.currentTarget) close();
				}}
				onKeyDown={onKeyDown}
			/>
			{open && (
				<div className="pt-2">
					<p
						id="issue-results-heading"
						className="px-1 text-muted-foreground text-xs uppercase tracking-wide"
					>
						{asked === '' ? TRACKER_TERMS[tracker].suggested : 'Results'}
					</p>
					{/* Always there, so that a screen reader is told when it changes. */}
					<p role="status" className="px-1 text-muted-foreground text-xs">
						{said ?? (issues.length > 0 ? '' : nothing)}
					</p>
					<div
						id="issue-results"
						role="listbox"
						aria-labelledby="issue-results-heading"
						data-testid="issue-results"
						className={waiting ? 'opacity-60' : undefined}
					>
						{issues.map((issue, i) => {
							const linked = linkedIds.has(issue.id);
							const Mark = linked ? Check : Plus;
							return (
								// A raw button because it is a full-width row, and an option.
								<button
									key={issue.id}
									type="button"
									tabIndex={-1}
									id={optionId(issue)}
									role="option"
									aria-selected={i === at}
									aria-label={`${shownKey(issue, repository)} ${issue.title}${linked ? ', linked' : ''}`}
									data-testid={`issue-option-${issue.key}`}
									className={`flex w-full items-center gap-1.5 rounded px-1 py-1 text-left ${
										i === at ? 'bg-secondary' : ''
									}`}
									// The press would take the focus, and with it the results.
									onMouseDown={(e) => e.preventDefault()}
									onMouseMove={() => setActive(i)}
									onClick={() => !linked && onLink(issue)}
								>
									<IssueLine issue={issue} repository={repository} />
									<Mark
										className={`size-3.5 shrink-0 ${linked ? 'text-foreground' : 'text-muted-foreground'}`}
										aria-hidden
									/>
								</button>
							);
						})}
					</div>
				</div>
			)}
		</div>
	);
}
