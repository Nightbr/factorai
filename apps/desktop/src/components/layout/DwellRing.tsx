import { ProgressRing } from '@components/layout/ProgressRing';

/**
 * The filling ring that shows a drag-hold is being timed (specs/05-features.md
 * F1, DESIGN.md's Dwell Rule).
 *
 * **It exists to make a timed gesture discoverable.** Holding a dragged project
 * over another one means something a pass over it does not — but a hold with no
 * feedback is a hold nobody performs, because there is no reason to keep holding.
 * The ring is what turns "nothing is happening" into "something is about to".
 *
 * An SVG arc rather than a CSS animation, and that is the point: the sweep is
 * driven by a *measured* elapsed fraction, so it cannot drift from the timer that
 * actually decides the outcome. A CSS keyframe of the same duration would be a
 * second clock telling a similar story.
 *
 * `currentColor`, so it inherits the row's text colour and needs no palette entry
 * of its own — the row is already carrying the lift's tone.
 */
export function DwellRing({ progress }: { progress: number }) {
	// 14px to sit level with the row's other glyphs (`IconButton` renders its
	// icons at that size).
	return (
		<ProgressRing
			progress={progress}
			size={14}
			stroke={1.5}
			strokeLinecap="round"
			className="text-muted-foreground"
			data-testid="dwell-ring"
		/>
	);
}
