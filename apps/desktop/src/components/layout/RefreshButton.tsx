import { IconButton } from '@factorai/ui';
import { useIsFetching, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { useState } from 'react';

/**
 * A refresh affordance that spins while the data it refetches is in flight.
 *
 * The file panel's two refresh buttons used to invalidate and look identical
 * afterwards, so on a repository large enough for the walk to take a moment the
 * only feedback was rows changing — or not, if nothing had. `useIsFetching` on
 * the same key the click invalidates is what makes the spin *report* rather than
 * merely reassure: it turns for exactly as long as there is work.
 *
 * **It stops on a rotation boundary**, via `animationiteration` rather than a
 * timer. A refetch that resolves in 20ms would otherwise flash a spinner for one
 * frame and stop the icon at whatever angle it reached, which reads as a glitch;
 * letting the current turn finish means the shortest possible refresh is one
 * clean rotation and a long one is a whole number of them. 600ms is that turn —
 * fast enough to look like a response to the click, slow enough to be a rotation
 * and not a blur.
 *
 * The spin is deliberately **not** behind `motion-safe:`, which would be the
 * house instinct: with the animation suppressed no `animationiteration` ever
 * fires, so the state that the event clears would latch on forever. A spinner is
 * also the essential-feedback case rather than decoration, and moves
 * only while the refresh is in progress.
 */
export function RefreshButton({
	label,
	queryKey,
	onRefresh,
}: {
	label: string;
	queryKey: readonly unknown[];
	/** Asks in place of invalidating `queryKey`, which still says when to stop. */
	onRefresh?: () => void;
}) {
	const queryClient = useQueryClient();
	const fetching = useIsFetching({ queryKey }) > 0;
	const [spinning, setSpinning] = useState(false);

	return (
		<IconButton
			aria-label={label}
			title={label}
			aria-busy={spinning}
			onClick={() => {
				setSpinning(true);
				if (onRefresh) onRefresh();
				else void queryClient.invalidateQueries({ queryKey });
			}}
		>
			{/* The handler is re-attached every render, so it closes over the current
			    `fetching` — no ref needed to read it from inside the animation. */}
			<RefreshCw
				className={spinning ? 'animate-spin [animation-duration:600ms]' : undefined}
				onAnimationIteration={() => {
					if (!fetching) setSpinning(false);
				}}
			/>
		</IconButton>
	);
}
