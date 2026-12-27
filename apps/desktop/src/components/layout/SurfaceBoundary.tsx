import { Button, cn, IconButton } from '@factorai/ui';
import { Copy, ExternalLink, RotateCw, TriangleAlert } from 'lucide-react';
import { Component, type ErrorInfo, type ReactNode, useState } from 'react';
import { crashContext, currentSituation } from '@lib/crashContext';
import { crashReport, issueUrl } from '@lib/crashReport';
import { toastFailure } from '@lib/errorToast';
import { openOutside } from '@lib/openOutside';
import { copyText } from '@lib/tauri';

interface SurfaceBoundaryProps {
	/** What crashed, as the title says it: `The file panel`. */
	name: string;
	/** What the crash did not take with it, as one sentence. */
	survived?: string;
	/** What the surface is showing. A box is about one subject — one file, one
	 *  session, one tab — so it clears when this changes. */
	resetKey?: string;
	/** For a surface too narrow to hold a box: one button that retries. */
	compact?: boolean;
	/** The box's own size and edges, where the surface used to draw them. For a
	 *  compact one, where its button sits. */
	className?: string;
	children: ReactNode;
}

interface SurfaceBoundaryState {
	error: Error | null;
	componentStack: string | null;
}

/**
 * One surface's error boundary (specs/05-features.md F17, ADR-0093).
 *
 * A render error under it costs that surface and nothing beside it: the box is
 * drawn where the surface was, and a running terminal next door never hears of
 * it. `ErrorBoundary` stays the floor for whatever has no box to fall into.
 *
 * It catches what any React boundary does, which is a throw from a render or an
 * effect. An event handler, a timer and a rejected promise all go to
 * `lib/globalErrors`.
 */
export class SurfaceBoundary extends Component<SurfaceBoundaryProps, SurfaceBoundaryState> {
	state: SurfaceBoundaryState = { error: null, componentStack: null };

	static getDerivedStateFromError(error: Error): Partial<SurfaceBoundaryState> {
		return { error };
	}

	componentDidCatch(error: Error, info: ErrorInfo): void {
		this.setState({ componentStack: info.componentStack ?? null });
		console.error(`[factorai] ${this.props.name} crashed`, error, info.componentStack);
	}

	componentDidUpdate(prevProps: SurfaceBoundaryProps, prevState: SurfaceBoundaryState): void {
		// **Only a box that was already up clears.** When the new subject is itself
		// what throws, the error and the key arrive in one commit, and clearing it
		// here would render the same crash a second time to no end.
		if (prevState.error && prevProps.resetKey !== this.props.resetKey) this.retry();
	}

	retry = (): void => {
		this.setState({ error: null, componentStack: null });
	};

	render(): ReactNode {
		const { error, componentStack } = this.state;
		const { name, survived, compact, className, children } = this.props;
		if (!error) return children;
		if (compact) {
			const label = `${name} crashed. Try again`;
			return (
				<IconButton
					size="md"
					aria-label={label}
					title={label}
					onClick={this.retry}
					className={cn('mx-auto mt-2 text-destructive', className)}
				>
					<TriangleAlert />
				</IconButton>
			);
		}
		return (
			<SurfaceCrash
				name={name}
				survived={survived}
				error={error}
				componentStack={componentStack}
				className={className}
				onRetry={this.retry}
			/>
		);
	}
}

interface SurfaceCrashProps {
	name: string;
	survived?: string;
	error: Error;
	componentStack: string | null;
	className?: string;
	onRetry: () => void;
}

/**
 * The box a crashed surface leaves (DESIGN.md § Crash Box).
 *
 * **Not `CrashScreen` at a smaller size.** That one owns Reload, and reloading
 * the webview throws away the scrollback of every terminal that was fine. This
 * one offers to draw the surface again, which costs nothing.
 */
function SurfaceCrash({
	name,
	survived = 'The rest of the app is not affected.',
	error,
	componentStack,
	className,
	onRetry,
}: SurfaceCrashProps) {
	const [situation] = useState(currentSituation);
	const ctx = crashContext(error, componentStack, situation);
	// React indents every frame, which in a column this narrow is width lost.
	const stack = componentStack?.trim().replace(/^\s+/gm, '');

	async function copyDetails() {
		try {
			await copyText(crashReport(ctx));
		} catch (err) {
			toastFailure('Could not copy the details', err);
		}
	}

	return (
		<div
			role="alert"
			data-testid="surface-crash"
			// It scrolls itself, for a split dragged shorter than the least it needs.
			className={cn('flex h-full min-h-0 w-full overflow-auto p-4 text-foreground', className)}
		>
			{/* `m-auto`, not `items-center`: a centred flex child taller than its
			    scroller has its top cut off where no scrolling reaches it. */}
			<div className="m-auto flex max-h-full w-full max-w-md flex-col gap-3">
				<h2 className="flex items-center gap-2 font-medium text-sm">
					<TriangleAlert className="size-3.5 shrink-0 text-destructive" aria-hidden />
					{name} crashed
				</h2>
				<p className="text-muted-foreground text-xs">{survived}</p>
				{/* The one part that gives way when the surface is short, so that Try
				    again is on screen without scrolling for it. */}
				<pre className="max-h-48 min-h-14 shrink select-text overflow-auto whitespace-pre-wrap rounded-md border border-border bg-background p-2.5 font-mono text-xs [overflow-wrap:anywhere]">
					{`${error.name}: ${error.message}`}
					{stack && <span className="text-muted-foreground">{`\n${stack}`}</span>}
				</pre>
				<div className="flex flex-wrap items-center gap-1.5">
					<Button variant="outline" size="sm" onClick={onRetry}>
						<RotateCw /> Try again
					</Button>
					<Button variant="quiet" size="sm" onClick={() => void copyDetails()}>
						<Copy /> Copy details
					</Button>
					<Button variant="quiet" size="sm" onClick={() => openOutside(issueUrl(ctx))}>
						<ExternalLink /> Report an issue
					</Button>
				</div>
			</div>
		</div>
	);
}
