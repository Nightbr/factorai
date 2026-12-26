import type { ChatRow } from '@factorai/types';
import { cn } from '@factorai/ui';
import { Bell, CircleCheck, CircleSlash, CircleX } from 'lucide-react';

const OUTCOMES = {
	completed: { Icon: CircleCheck, tone: 'text-status-working' },
	failed: { Icon: CircleX, tone: 'text-destructive' },
	stopped: { Icon: CircleSlash, tone: undefined },
	update: { Icon: Bell, tone: undefined },
};

/** News of a background task, in Claude Code's own words. Its name can be a
 *  whole command, so the name gives way before what happened to it (F3). */
export function TaskNotice({ row, task }: { row: ChatRow; task: NonNullable<ChatRow['task']> }) {
	const { Icon, tone } = OUTCOMES[task];
	const text = row.text.replace(/\s+/g, ' ');
	const [, subject, name, outcome] = /^([^"]*)(".*")([^"]*)$/.exec(text) ?? [];
	return (
		<div
			role="note"
			aria-label="Background task"
			// The glyph sits in the column of the tool rows' glyphs.
			className="flex min-h-7 items-center gap-2 pr-3 pl-8 text-xs text-muted-foreground"
			title={text}
		>
			<Icon aria-hidden className={cn('size-3.5 shrink-0', tone)} />
			{name ? (
				// Not `truncate`: its `nowrap` drops the space the outcome starts with.
				<span className="flex min-w-0 whitespace-pre">
					<span className="shrink-0">{subject}</span>
					<span className="min-w-0 shrink-[9999] overflow-hidden text-ellipsis text-secondary-foreground">
						{name}
					</span>
					<span className="min-w-0 overflow-hidden text-ellipsis">{outcome}</span>
				</span>
			) : (
				<span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
			)}
		</div>
	);
}
