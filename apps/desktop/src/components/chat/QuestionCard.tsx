import type { ChatRow, AgentId } from '@factorai/types';
import { Button, IconButton, Input, cn } from '@factorai/ui';
import type { IDisposable } from '@xterm/xterm';
import { ArrowRight, Check, ChevronLeft, ChevronRight, CircleHelp } from 'lucide-react';
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
	activeScreen,
	answerQuestion,
	questionOn,
	switchQuestion,
	type ActiveQuestion,
	type Answer,
} from './answerQuestion';
import { NOT_ANSWERED, collectQuestion, questionsFor, type QuestionSet } from './questions';
import { pooledTerminal } from '@components/terminal/Terminal';
import { reasonOf } from '@lib/errors';

interface Props {
	sessionId: string;
	terminalId: string;
	row: ChatRow;
	agent: AgentId | null;
	children: ReactNode;
}

export function QuestionCard({ sessionId, terminalId, row, agent, children }: Props) {
	const active = useMemo(() => {
		const set = questionsFor(row, agent);
		return set && { sessionId, terminalId, set };
	}, [sessionId, terminalId, row, agent]);
	if (!active) return children;
	return (
		<LiveQuestion key={active.set.callId} active={active}>
			{children}
		</LiveQuestion>
	);
}

/** Long enough for the record of an ordinary question to arrive first. */
const UNRECORDED_MS = 750;

/** A question on the CLI's screen that is not in the transcript. Claude Code
 *  can hold the whole message back until the answer (F3, ADR-0106). */
export function UnrecordedQuestion({
	sessionId,
	terminalId,
}: Pick<Props, 'sessionId' | 'terminalId'>) {
	const [read, setRead] = useState<{ set: QuestionSet; key: number } | null>(null);
	useEffect(() => {
		const term = pooledTerminal(sessionId)?.term;
		if (!term) return;
		function refresh() {
			const found = term && questionOn(term);
			if (!found) return;
			setRead((now) => {
				const set = collectQuestion(now?.set ?? null, found);
				if (set === now?.set) return now;
				// A question that adds to the set keeps the answers given so far.
				const grew = now?.set.questions.every((q, i) => !q.question || q === set.questions[i]);
				return { set, key: (now?.key ?? 0) + (grew ? 0 : 1) };
			});
		}
		let parsed: IDisposable | undefined;
		const timer = window.setTimeout(() => {
			parsed = term.onWriteParsed(refresh);
			refresh();
		}, UNRECORDED_MS);
		return () => {
			clearTimeout(timer);
			parsed?.dispose();
		};
	}, [sessionId, terminalId]);
	const active = useMemo(
		() => read && { sessionId, terminalId, set: read.set },
		[sessionId, terminalId, read],
	);
	return active && <LiveQuestion key={read?.key} active={active} />;
}

interface Draft {
	selected: number[];
	custom: string;
}

function LiveQuestion({ active, children }: { active: ActiveQuestion; children?: ReactNode }) {
	const { set } = active;
	const answers = useRef<string[]>([]);
	const action = useRef<AbortController | null>(null);
	const [index, setIndex] = useState(-1);
	const [error, setError] = useState('');
	const [busy, setBusy] = useState(false);
	// A choice stays here, unsent, while the reader looks at another question.
	const [drafts, setDrafts] = useState<Record<number, Draft>>({});
	const [unanswered, setUnanswered] = useState(0);
	const moved = useRef(false);
	const card = useRef<HTMLDivElement>(null);
	// Before the paint, so a set that grows by a question does not blink.
	useLayoutEffect(() => {
		const term = pooledTerminal(active.sessionId)?.term;
		if (!term) return;
		function refresh() {
			const screen = activeScreen(active, answers.current)?.screen;
			if (action.current && (!screen || screen.index === index)) return;
			setIndex(screen?.index ?? -1);
			if (!screen) return;
			setUnanswered(screen.unanswered);
			// Start from an answer the CLI already has, such as one given in Terminal.
			const given = { selected: screen.checked, custom: screen.custom };
			setDrafts((now) => (now[screen.index] ? now : { ...now, [screen.index]: given }));
		}
		const write = term.onWriteParsed(refresh);
		const resize = term.onResize(refresh);
		refresh();
		return () => {
			write.dispose();
			resize.dispose();
		};
	}, [active, index]);
	useEffect(
		() => () => {
			action.current?.abort();
		},
		[],
	);
	useLayoutEffect(() => {
		setBusy(false);
		if (index === -1 || !moved.current) return;
		moved.current = false;
		card.current?.scrollIntoView({ block: 'nearest' });
		card.current?.focus({ preventScroll: true });
	}, [index]);
	if (index === -1) return children;
	const many = set.questions.length > 1;
	// Only Claude Code has a review screen after the last question.
	const end = set.agent === 'claude' ? set.questions.length : set.questions.length - 1;
	const canGo = { previous: many && index > 0, next: many && index < end };
	async function run(work: (signal: AbortSignal) => Promise<void>) {
		if (action.current || error) return;
		const control = new AbortController();
		action.current = control;
		moved.current = true;
		setBusy(true);
		try {
			await work(control.signal);
			// A single number can submit the entire turn. Leave this screen
			// disabled until the CLI actually advances (ADR-0103).
			if (!control.signal.aborted) {
				const next = activeScreen(active, answers.current);
				if (next && next.screen.index !== index) setIndex(next.screen.index);
			}
		} catch (e) {
			if (!control.signal.aborted) setError(reasonOf(e));
		} finally {
			action.current = null;
		}
	}
	function send(answer: Answer) {
		return run((signal) => {
			const q = set.questions[answer.index];
			if (q)
				answers.current[answer.index] = answer.selected
					.map((i) => q.options[i]?.label ?? answer.other)
					.join(', ');
			return answerQuestion(active, answers.current, answer, signal);
		});
	}
	function go(kind: 'previous' | 'next') {
		if (canGo[kind])
			void run((signal) => switchQuestion(active, answers.current, index, kind, signal));
	}

	return (
		<div
			ref={card}
			tabIndex={-1}
			role="group"
			aria-label="Agent question"
			className="rounded-lg border border-border bg-card p-3 text-sm shadow-sm focus:outline-none"
			onKeyDown={(e) => {
				if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
				if (!many || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
				// In a custom answer the arrows move the text cursor.
				if (e.target instanceof HTMLInputElement) return;
				e.preventDefault();
				go(e.key === 'ArrowLeft' ? 'previous' : 'next');
			}}
		>
			<QuestionForm
				key={index}
				index={index}
				active={active}
				answers={answers.current}
				draft={drafts[index] ?? { selected: [], custom: '' }}
				onDraft={(draft) => setDrafts((now) => ({ ...now, [index]: draft }))}
				onSubmit={(ans) => void send(ans)}
				unanswered={unanswered}
				canGo={canGo}
				onGo={go}
				disabled={busy || !!error}
			/>
			{error && (
				<p role="alert" className="mt-2 text-xs text-destructive">
					{error}
				</p>
			)}
		</div>
	);
}

interface FormProps {
	index: number;
	active: ActiveQuestion;
	answers: string[];
	draft: Draft;
	onDraft: (draft: Draft) => void;
	onSubmit: (answer: Answer) => void;
	unanswered: number;
	canGo: { previous: boolean; next: boolean };
	onGo: (kind: 'previous' | 'next') => void;
	disabled: boolean;
}

function QuestionForm({
	index,
	active,
	answers,
	draft,
	onDraft,
	onSubmit,
	unanswered,
	canGo,
	onGo,
	disabled,
}: FormProps) {
	const { questions } = active.set;
	const q = questions[index];
	const { selected, custom } = draft;
	const setSelected = (next: number[]) => onDraft({ selected: next, custom });
	const buttons = useRef<(HTMLButtonElement | null)[]>([]);
	const extra = q?.options.length ?? 0;
	const other = selected.includes(extra);
	const last = index === questions.length - 1;
	const next = q && questions.length > 1 && (!last || active.set.agent === 'claude');
	const customField = useRef<HTMLInputElement>(null);
	const options = q ? [...q.options, { label: 'Other', description: '' }] : [];
	// Codex sends every answer from its last question.
	const early = active.set.agent === 'codex' && last && unanswered > 1;
	const ready = q
		? selected.length > 0 && (!other || custom.trim().length > 0)
		: answers.some(Boolean);
	const canSubmit = !disabled && !early && ready;
	function choose(i: number) {
		const next = q.multiSelect
			? selected.includes(i)
				? selected.filter((n) => n !== i)
				: [...selected, i].sort((a, b) => a - b)
			: [i];
		setSelected(next);
		if (i === extra && next.includes(i)) requestAnimationFrame(() => customField.current?.focus());
	}
	return (
		<>
			<div className="mb-2 flex items-center gap-2 text-xs font-medium text-muted-foreground">
				<CircleHelp className="size-4 text-primary" />
				<span className="truncate">{q ? q.header || 'Question' : 'Review answers'}</span>
				{questions.length > 1 && (
					<span className="ml-auto flex shrink-0 items-center gap-1">
						<IconButton
							size="md"
							title="Previous question"
							aria-label="Previous question"
							disabled={disabled || !canGo.previous}
							onClick={() => onGo('previous')}
						>
							<ChevronLeft />
						</IconButton>
						{q && (
							<span className="tabular-nums">
								{index + 1} of {questions.length}
							</span>
						)}
						<IconButton
							size="md"
							title="Next question"
							aria-label="Next question"
							disabled={disabled || !canGo.next}
							onClick={() => onGo('next')}
						>
							<ChevronRight />
						</IconButton>
					</span>
				)}
			</div>
			{q ? (
				<>
					<h3 className="mb-3 text-sm font-semibold [overflow-wrap:anywhere]">{q.question}</h3>
					<div
						className="flex flex-col gap-1.5"
						role={q.multiSelect ? 'group' : 'radiogroup'}
						aria-label={q.question}
					>
						{options.map(({ label, description }, i) => {
							const checked = selected.includes(i);
							return (
								<Button
									key={i === extra ? 'custom' : `option-${label}`}
									ref={(el) => {
										buttons.current[i] = el;
									}}
									variant="ghost"
									role={q.multiSelect ? 'checkbox' : 'radio'}
									aria-checked={checked}
									aria-label={label}
									disabled={disabled}
									className={cn(
										'h-auto min-h-9 w-full justify-start gap-2.5 whitespace-normal border px-3 py-2 text-left hover:bg-secondary hover:text-foreground',
										checked ? 'border-primary/70 bg-primary/5' : 'border-border',
									)}
									onClick={() => choose(i)}
									onKeyDown={(e) => {
										// With several questions the sideways arrows switch between them.
										const keys = ['ArrowUp', 'ArrowDown'];
										if (questions.length === 1) keys.push('ArrowLeft', 'ArrowRight');
										if (!keys.includes(e.key)) return;
										e.preventDefault();
										const offset = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1;
										const to = (i + offset + options.length) % options.length;
										buttons.current[to]?.focus();
										if (!q.multiSelect) setSelected([to]);
									}}
								>
									<span
										aria-hidden
										className={cn(
											'flex size-4 shrink-0 items-center justify-center border border-muted-foreground/60',
											q.multiSelect ? 'rounded' : 'rounded-full',
											checked && 'border-primary bg-primary text-primary-foreground',
										)}
									>
										{checked &&
											(q.multiSelect ? (
												<Check className="size-3" />
											) : (
												<span className="size-1.5 rounded-full bg-primary-foreground" />
											))}
									</span>
									<span className="flex min-w-0 flex-col gap-0.5 [overflow-wrap:anywhere]">
										{label}
										{description && (
											<span className="font-normal text-xs text-muted-foreground">
												{description}
											</span>
										)}
									</span>
								</Button>
							);
						})}
					</div>
					{other && (
						<Input
							aria-label="Custom answer"
							ref={customField}
							disabled={disabled}
							className="mt-2"
							placeholder="Write your answer…"
							maxLength={256}
							value={custom}
							onChange={(e) => onDraft({ selected, custom: e.target.value })}
						/>
					)}
				</>
			) : (
				<dl className="grid gap-2">
					{questions.map((item, n) => (
						<div key={item.question || n}>
							<dt className="text-xs text-muted-foreground">{item.question || item.header}</dt>
							<dd
								className={cn(
									'[overflow-wrap:anywhere]',
									answers[n] ? 'font-medium' : 'text-muted-foreground',
								)}
							>
								{answers[n] || NOT_ANSWERED}
							</dd>
						</div>
					))}
				</dl>
			)}
			<div className="mt-3 flex items-center gap-2">
				<span className="truncate text-xs text-muted-foreground">
					{early
						? 'Answer the other questions first.'
						: q
							? q.multiSelect
								? 'Choose one or more'
								: 'Choose one'
							: 'Check your answers before sending.'}
				</span>
				<Button
					size="sm"
					className="ml-auto shrink-0"
					disabled={!canSubmit}
					onClick={() => onSubmit({ index, selected, other: other ? custom.trim() : '' })}
				>
					{next
						? last
							? 'Review answers'
							: 'Next'
						: !q || questions.length > 1
							? 'Submit answers'
							: 'Submit answer'}
					<ArrowRight />
				</Button>
			</div>
		</>
	);
}
