import type { ChatRow } from '@factorai/types';
import { IconButton, cn } from '@factorai/ui';
import {
	Bot,
	ChevronRight,
	Circle,
	CircleCheck,
	CircleDot,
	CircleHelp,
	Copy,
	Folder,
	Globe,
	ListChecks,
	type LucideIcon,
	Pencil,
	Search,
	Sparkles,
	SquareArrowOutUpRight,
	SquareTerminal,
	FileText,
	Wrench,
} from 'lucide-react';
import { memo, type ReactNode } from 'react';
import { FileIcon } from '@components/files/FileIcon';
import { HighlightedCode } from '@components/viewer/HighlightedCode';
import { basename } from '@lib/paths';
import { useChatFile } from './ChatLinks';
import { ChatMarkdown } from './ChatMarkdown';
import { OutputImage } from './OutputImage';
import { copy } from './copy';
import { NOT_ANSWERED, questionsFor, recordedAnswers } from './questions';
import {
	type Code,
	type PlanStep,
	type ToolCall,
	type ToolKind,
	describeCall,
	editCounts,
	outputCode,
	runSentence,
	toolState,
	verbFor,
} from './tools';

/** A call and the result that answered it, when both are on the page. */
export interface ToolEntry {
	row: ChatRow;
	result?: ChatRow;
}

type OnOpen = (keys: string[], open: boolean) => void;

const GLYPHS: Record<ToolKind, LucideIcon> = {
	command: SquareTerminal,
	read: FileText,
	edit: Pencil,
	search: Search,
	list: Folder,
	fetch: Globe,
	web: Globe,
	agent: Bot,
	plan: ListChecks,
	skill: Sparkles,
	question: CircleHelp,
	other: Wrench,
};

const SUMMARY =
	'flex h-7 list-none items-center gap-2 rounded-md px-3 text-xs text-muted-foreground transition-colors hover:bg-secondary/50 hover:text-foreground';

function Chevron({ open }: { open: boolean }) {
	return <ChevronRight className={cn('size-3 shrink-0', open && 'rotate-90')} />;
}

function Section({
	label,
	truncated,
	code,
	prose,
	images,
}: {
	label: string;
	truncated: boolean;
	code: Code;
	prose?: boolean;
	/** What came back beside the text, or in place of it. */
	images?: ReactNode;
}) {
	const { source, language, firstLine } = code;
	// Lines that must stay aligned scroll sideways. Everything else wraps.
	const rigid = firstLine !== undefined || language === 'diff';
	return (
		<section aria-label={label} className="border-border [&+section]:border-t">
			<div className="flex h-7 items-center justify-between gap-2 px-2.5 text-muted-foreground">
				<span>
					{label}
					{truncated ? ' (truncated)' : ''}
				</span>
				{source && (
					<IconButton
						title={`Copy ${label.toLowerCase()}`}
						aria-label={`Copy ${label.toLowerCase()}`}
						onClick={() => copy(source)}
					>
						<Copy />
					</IconButton>
				)}
			</div>
			{(source || !images) && (
				<div className="max-h-72 overflow-auto px-2.5 pb-2 text-secondary-foreground">
					{!source ? (
						<p className="text-muted-foreground">Nothing recorded</p>
					) : prose ? (
						<ChatMarkdown text={source} />
					) : (
						<div className="flex min-w-fit gap-3 font-mono leading-relaxed">
							{firstLine !== undefined && (
								<div
									aria-hidden
									className="shrink-0 select-none whitespace-pre text-right text-muted-foreground/60"
								>
									{source
										.split('\n')
										.map((_, i) => firstLine + i)
										.join('\n')}
								</div>
							)}
							<pre
								className={cn(
									'm-0',
									rigid
										? 'whitespace-pre'
										: 'w-0 grow whitespace-pre-wrap [overflow-wrap:anywhere]',
								)}
							>
								<HighlightedCode source={source} language={language} />
							</pre>
						</div>
					)}
				</div>
			)}
			{images && <div className="grid justify-items-start gap-2 px-2.5 pb-2.5">{images}</div>}
		</section>
	);
}

const STEPS = {
	completed: { Icon: CircleCheck, label: 'Done', className: 'text-muted-foreground' },
	in_progress: { Icon: CircleDot, label: 'In progress', className: 'font-medium text-foreground' },
	pending: { Icon: Circle, label: 'To do', className: 'text-secondary-foreground' },
};

function Plan({ steps }: { steps: PlanStep[] }) {
	return (
		<ul aria-label="Plan" className="grid gap-1 px-2.5 py-2">
			{steps.map(({ id, text, status }) => {
				const { Icon, label, className } = STEPS[status];
				return (
					<li key={id} className={cn('flex items-start gap-2', className)}>
						<Icon aria-hidden className="mt-px size-3.5 shrink-0" />
						<span className="sr-only">{label}:</span>
						<span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
					</li>
				);
			})}
		</ul>
	);
}

const INPUT_LABELS: Partial<Record<ToolKind, string>> = {
	command: 'Command',
	edit: 'Changes',
	fetch: 'Prompt',
	agent: 'Prompt',
};

/** Mounted only while the row is open: most calls are never read. */
function ToolBody({
	row,
	result,
	call,
	sessionId,
}: ToolEntry & { call: ToolCall; sessionId: string }) {
	const patch = result?.patch;
	const input: Code | null = patch ? { source: patch, language: 'diff' } : call.input;
	const output = outputCode(row, result);
	const answer = result ?? row;
	const count = answer.kind === 'result' ? (answer.imageCount ?? 0) : 0;
	const name = call.file ? basename(call.file) : 'Image';
	const images = Array.from({ length: count }, (_, index) => (
		<OutputImage
			key={index}
			sessionId={sessionId}
			rowKey={answer.key}
			index={index}
			name={count > 1 ? `${name} (${index + 1} of ${count})` : name}
			description={call.file ?? call.target}
		/>
	));
	return (
		<div className="mx-3 mt-1 mb-2 overflow-hidden rounded-md border border-border bg-card text-xs">
			{call.steps.length > 0 ? (
				<Plan steps={call.steps} />
			) : (
				input && (
					<Section
						label={INPUT_LABELS[call.kind] ?? 'Input'}
						truncated={patch ? !!result?.truncated : row.truncated}
						code={input}
					/>
				)
			)}
			{output && call.steps.length === 0 && (
				<Section
					label={call.kind === 'agent' ? 'Report' : 'Output'}
					truncated={answer.truncated}
					code={output}
					images={count > 0 && images}
					prose={call.kind === 'agent' && !result?.failed}
				/>
			)}
			{!output && (!result || call.kind === 'agent') && row.kind === 'call' && (
				<p className="border-border px-2.5 py-1.5 text-muted-foreground [section+&]:border-t">
					{result ? 'Works in the background and reports to the agent' : 'No result yet'}
				</p>
			)}
		</div>
	);
}

const ToolRow = memo(function ToolRow({
	row,
	result,
	sessionId,
	live = false,
	open,
	onOpen,
}: ToolEntry & { sessionId: string; live?: boolean; open: boolean; onOpen: OnOpen }) {
	const call = describeCall(row);
	const file = useChatFile(call.file, call.line);
	const state = toolState(row, result, live);
	const counts = editCounts(row, result);
	const set =
		call.kind === 'question' && result
			? questionsFor(row, row.name === 'AskUserQuestion' ? 'claude' : 'codex')
			: null;
	const answers = set && result ? recordedAnswers(set, result) : [];
	const verb = answers.length ? 'Answered' : verbFor(call, state);
	// A command with a description reads as that sentence, so its state follows.
	const trailing = (state === 'live' || state === 'background') && !call.verb[0];
	const Glyph = GLYPHS[call.kind];
	const path = file?.relative ?? call.file ?? '';
	const folder = path.slice(0, Math.max(0, path.length - basename(path).length - 1));
	const note = [folder, call.note].filter(Boolean).join(' · ');
	return (
		<div className="group/row relative">
			<details open={open} onToggle={(e) => onOpen([row.key], e.currentTarget.open)}>
				<summary className={cn(SUMMARY, file && 'pr-9')}>
					<Chevron open={open} />
					{call.file ? (
						<FileIcon fileName={basename(call.file)} className="size-3.5 shrink-0" />
					) : (
						<Glyph aria-hidden className="size-3.5 shrink-0" />
					)}
					{verb && !trailing && (
						<span className={cn('shrink-0', state === 'live' && 'text-foreground')}>{verb}</span>
					)}
					{call.target && (
						<span
							className={cn(
								'min-w-0 truncate text-secondary-foreground',
								call.literal && 'font-mono',
							)}
							title={path || call.target}
						>
							{call.target}
						</span>
					)}
					{counts && (counts.added > 0 || counts.removed > 0) && (
						<span className="shrink-0 tabular-nums">
							{counts.added > 0 && <span className="text-git-added">+{counts.added}</span>}
							{counts.removed > 0 && (
								<span className="ml-1 text-git-deleted">−{counts.removed}</span>
							)}
						</span>
					)}
					{note && (
						// The quiet half gives way first, so the target survives a split.
						<span
							className={cn(
								'min-w-0 shrink-[9999] truncate',
								call.kind === 'command' && 'font-mono',
							)}
							title={note}
						>
							{note}
						</span>
					)}
					{answers.length > 0 && (
						<span
							className="ml-auto max-w-[50%] shrink-0 truncate font-medium text-foreground"
							title={answers.filter(Boolean).join(' · ')}
						>
							{answers.filter(Boolean).join(' · ')}
						</span>
					)}
					{trailing && (
						<span className={cn('ml-auto shrink-0', state === 'live' && 'text-foreground')}>
							{verb}
						</span>
					)}
					{state === 'failed' && <span className="ml-auto shrink-0 text-destructive">Failed</span>}
				</summary>
				{open && set && answers.length > 0 && (
					<dl className="mx-3 mt-1 grid gap-1 rounded-md border border-border bg-card p-2.5 text-sm">
						{set.questions.map((q, i) => (
							<div key={q.question}>
								<dt className="text-xs text-muted-foreground">{q.question}</dt>
								<dd className="[overflow-wrap:anywhere]">{answers[i] || NOT_ANSWERED}</dd>
							</div>
						))}
					</dl>
				)}
				{open && <ToolBody row={row} result={result} call={call} sessionId={sessionId} />}
			</details>
			{/* A sibling of the disclosure, never a child: a control inside a
			    summary is two controls in one to a screen reader. */}
			{file && (
				<IconButton
					className="absolute top-[5px] right-3 opacity-0 focus-visible:opacity-100 group-hover/row:opacity-100"
					title={`Open ${file.relative}`}
					aria-label={`Open ${file.relative}`}
					onClick={file.open}
				>
					<SquareArrowOutUpRight />
				</IconButton>
			)}
		</div>
	);
});

/** Two calls read as fast as the line that would replace them. */
const FOLD = 3;

/** The calls between two messages. Finished ones fold into a sentence. One
 *  that runs, or waits for the human, stays in view (F3). */
export function ToolGroup({
	sessionId,
	entries,
	current,
	working,
	opened,
	onOpen,
}: {
	sessionId: string;
	entries: ToolEntry[];
	/** These are the conversation's latest rows. */
	current: boolean;
	working: boolean;
	opened: ReadonlySet<string>;
	onOpen: OnOpen;
}) {
	const waiting = current ? entries.filter((e) => e.row.kind === 'call' && !e.result) : [];
	const settled = entries.filter((e) => !waiting.includes(e));
	const list = (items: ToolEntry[]) =>
		items.map(({ row, result }) => (
			<ToolRow
				key={row.key}
				sessionId={sessionId}
				row={row}
				result={result}
				live={working && waiting.length > 0 && !result}
				open={opened.has(row.key)}
				onOpen={onOpen}
			/>
		));
	if (settled.length < FOLD) return <div>{list(entries)}</div>;
	const rows = settled.map((e) => e.row);
	const run = `run:${rows[0].key}`;
	// A row somebody is reading keeps its run open when the run folds.
	const open = opened.has(run) || rows.some((row) => opened.has(row.key));
	const kinds = new Set(rows.map((row) => describeCall(row).kind));
	const [kind] = kinds;
	const Glyph = kinds.size === 1 ? GLYPHS[kind] : Wrench;
	const failed = settled.filter((e) => e.row.failed || e.result?.failed).length;
	const sentence = runSentence(rows);
	return (
		<div>
			<details
				open={open}
				onToggle={(e) => {
					// Rows inside toggle too, and the event of one reaches here in React.
					if (e.target !== e.currentTarget) return;
					const now = e.currentTarget.open;
					onOpen(now ? [run] : [run, ...rows.map((row) => row.key)], now);
				}}
			>
				<summary className={SUMMARY}>
					<Chevron open={open} />
					<Glyph aria-hidden className="size-3.5 shrink-0" />
					<span className="min-w-0 truncate" title={sentence}>
						{sentence}
					</span>
					{failed > 0 && (
						<span className="ml-auto shrink-0 text-destructive tabular-nums">{failed} failed</span>
					)}
				</summary>
				{open && <div className="ml-4.5 border-l border-border/60 pl-1">{list(settled)}</div>}
			</details>
			{list(waiting)}
		</div>
	);
}
