import { ChevronRight } from 'lucide-react';
import type { ComponentType, ReactNode, SVGProps } from 'react';

/**
 * One integration as a card that folds to its header, the way an agent's card
 * does (F11, F30): the header answers "is it working", the body is for the
 * time it is not.
 */
export function IntegrationCard({
	id,
	icon: Icon,
	name,
	provides,
	version,
	badge,
	muted,
	open,
	onOpen,
	children,
}: {
	id: string;
	icon: ComponentType<SVGProps<SVGSVGElement>>;
	name: string;
	/** What a session gets from it: "Pull requests, issues". */
	provides: string;
	version?: string | null;
	badge?: ReactNode;
	muted?: boolean;
	open: boolean;
	onOpen: (open: boolean) => void;
	children: ReactNode;
}) {
	const bodyId = `settings-integration-${id}-body`;
	return (
		<div data-testid={`settings-integration-${id}`} className="rounded-md border border-border">
			{/* The disclosure pattern: the heading holds the button, not the other
			    way round, so it stays a heading for a screen reader. A raw button
			    because it is a full-width row, as the agent cards' header is. */}
			<h4 className="font-normal">
				<button
					type="button"
					id={`settings-integration-${id}-toggle`}
					aria-expanded={open}
					aria-controls={bodyId}
					data-testid={`settings-integration-${id}-toggle`}
					onClick={() => onOpen(!open)}
					className={`flex w-full items-center gap-2 px-3 py-2 text-left ${open ? 'border-b border-border' : ''} ${
						muted ? 'text-muted-foreground' : ''
					}`}
				>
					<ChevronRight
						className={`size-3.5 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-90' : ''}`}
						aria-hidden
					/>
					<Icon className="size-4 shrink-0" aria-hidden />
					<span className="min-w-0 flex-1 truncate text-sm">
						{name}
						<span className="pl-2 text-muted-foreground text-xs">{provides}</span>
					</span>
					{version && <span className="font-mono text-muted-foreground text-xs">{version}</span>}
					{badge}
				</button>
			</h4>
			<div id={bodyId} hidden={!open} className="divide-y divide-border px-3">
				{children}
			</div>
		</div>
	);
}
