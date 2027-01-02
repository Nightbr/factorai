import { Button } from '@factorai/ui';
import type { ReactNode } from 'react';
import { BrandMark, BrandWordmark } from '@components/brand/Brand';
import { AgentMark } from '@components/layout/AgentMark';
import type { AgentUpdate } from '@hooks/useAgentUpdates';
import { useSettingsModal } from '@hooks/useSettingsModal';
import { useUpdater } from '@hooks/useUpdater';
import { useAgentUpdatesStore } from '@store/agentUpdatesStore';

/**
 * Every update there is, factorai's and the agents' (specs/05-features.md F14, F30).
 *
 * Only factorai's is installed from here. An agent's row leads to its card, which
 * says what owns the install and how to upgrade it.
 */
export function UpdateList({
	updates,
	onRestart,
	onLeave,
}: {
	updates: AgentUpdate[];
	onRestart: () => void;
	onLeave: () => void;
}) {
	const { state, checkNow } = useUpdater();
	const settings = useSettingsModal();
	// Not while factorai downloads its own: that can take minutes, and the agents can
	// be asked about meanwhile.
	const checking = useAgentUpdatesStore((s) => s.checking) || state.phase === 'checking';

	return (
		<div data-testid="update-list">
			<header className="flex h-9 items-center border-b border-border px-3">
				<h2 className="font-medium text-sm">Updates</h2>
			</header>
			{updates.length === 0 && state.phase !== 'ready' && (
				<p className="px-3 py-2.5 text-muted-foreground text-sm">Nothing to update.</p>
			)}
			<ul className="divide-y divide-border px-3">
				{state.phase === 'ready' && (
					<Row
						testId="update-row-app"
						mark={<BrandMark className="size-3.5 text-primary" />}
						name={<BrandWordmark />}
						versions={state.version}
					>
						<Button
							variant="outline"
							size="sm"
							onClick={() => {
								onLeave();
								onRestart();
							}}
						>
							Restart
						</Button>
					</Row>
				)}
				{updates.map(({ id, name, from, to }) => (
					<Row
						key={id}
						testId={`update-row-${id}`}
						mark={<AgentMark agent={id} aria-hidden />}
						name={name}
						versions={`${from} → ${to}`}
					>
						<Button
							variant="outline"
							size="sm"
							aria-label={`View ${name}`}
							onClick={() => {
								onLeave();
								settings.open('agents');
							}}
						>
							View
						</Button>
					</Row>
				))}
			</ul>
			<footer className="flex h-7 items-center border-t border-border px-1.5">
				<Button
					variant="quiet"
					size="sm"
					className="h-5 px-1.5 text-xs"
					data-testid="update-check-again"
					disabled={checking}
					onClick={checkNow}
				>
					{checking ? 'Checking…' : 'Check again'}
				</Button>
			</footer>
		</div>
	);
}

function Row({
	testId,
	mark,
	name,
	versions,
	children,
}: {
	testId: string;
	mark: ReactNode;
	name: ReactNode;
	versions: string;
	children: ReactNode;
}) {
	return (
		<li data-testid={testId} className="flex items-center gap-2 py-2">
			{mark}
			<div className="min-w-0 flex-1">
				<p className="truncate text-sm">{name}</p>
				<p className="truncate font-mono text-muted-foreground text-xs">{versions}</p>
			</div>
			{children}
		</li>
	);
}
