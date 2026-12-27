import { cn } from '@factorai/ui';
import type { SVGProps } from 'react';

/**
 * A ring that fills clockwise from twelve o'clock, over its own faint track.
 * `progress` goes from 0 to 1.
 *
 * `currentColor`, so it takes the tone of what it stands beside or around and
 * needs no palette entry of its own.
 *
 * Flat ends, so that it ends where `progress` says. Round ones reach further by
 * the width of the line, which closes a small ring at 97%. Pass
 * `strokeLinecap="round"` where the exact amount does not matter.
 */
export function ProgressRing({
	progress,
	size,
	stroke,
	className,
	...rest
}: { progress: number; size: number; stroke: number } & Omit<
	SVGProps<SVGSVGElement>,
	'ref' | 'stroke'
>) {
	const radius = (size - stroke) / 2;
	const circumference = 2 * Math.PI * radius;
	const clamped = Math.max(0, Math.min(1, progress));
	const circle = {
		cx: size / 2,
		cy: size / 2,
		r: radius,
		fill: 'none',
		stroke: 'currentColor',
		strokeWidth: stroke,
	};
	return (
		<svg
			width={size}
			height={size}
			viewBox={`0 0 ${size} ${size}`}
			className={cn('shrink-0', className)}
			aria-hidden="true"
			{...rest}
		>
			<circle {...circle} opacity={0.25} />
			{/* Not at zero: a round end draws a dot there. */}
			{clamped > 0 && (
				<circle
					{...circle}
					strokeDasharray={circumference}
					strokeDashoffset={circumference * (1 - clamped)}
					transform={`rotate(-90 ${size / 2} ${size / 2})`}
				/>
			)}
		</svg>
	);
}
