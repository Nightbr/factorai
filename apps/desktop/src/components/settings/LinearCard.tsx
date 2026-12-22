import type { LinearState, LinearStatus } from '@factorai/types';
import { Button, Input, SettingRow } from '@factorai/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, RefreshCw, TriangleAlert } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import IconLinear from '~icons/simple-icons/linear';
import { IntegrationCard } from '@components/settings/IntegrationCard';
import { formatError } from '@lib/errors';
import { queryKeys } from '@lib/queryKeys';
import { openOutside } from '@lib/openOutside';
import { isMacOS } from '@lib/platform';
import { cmd } from '@lib/tauri';
import { windowsHost } from '@lib/wsl';

/** Where a member creates a personal API key. */
const LINEAR_KEYS_URL = 'https://linear.app/settings/account/security';

// The selected host holds the key. A WSL window uses Linux storage (ADR-0098, ADR-0094).
const KEY_STORAGE = windowsHost
	? 'factorai keeps it in Windows Credential Manager.'
	: isMacOS()
		? 'factorai keeps it in your macOS keychain.'
		: 'factorai keeps it in the Linux keyring. On a system without one, it uses an unencrypted private file.';

const STATE_BADGE: Record<LinearState, { label: string; tone: string }> = {
	connected: { label: 'Connected', tone: 'bg-status-working/15 text-status-working' },
	notConnected: { label: 'Not connected', tone: 'bg-secondary text-muted-foreground' },
	keyRejected: { label: 'Key refused', tone: 'bg-status-waiting/15 text-status-waiting' },
	keyUnavailable: { label: 'Key unavailable', tone: 'bg-status-waiting/15 text-status-waiting' },
	unreachable: { label: 'Unreachable', tone: 'bg-secondary text-muted-foreground' },
};

/**
 * The Linear connection (F11, F34, ADR-0094).
 *
 * **It writes as you click**, like Profiles and unlike the rest of the modal: a
 * key is checked with Linear before it is kept, and "connected, unless you press
 * Cancel" is not something a keychain can hold.
 *
 * The key lives in the field's state until Linear accepts it and nowhere else in
 * the renderer. It does not go through `useMutation`, whose cache would keep it
 * as the call's variables.
 */
export function LinearCard() {
	const queryClient = useQueryClient();
	const query = useQuery({
		queryKey: queryKeys.linear(),
		queryFn: () => cmd.linearStatus(),
		// Asked each time the section opens and not on a poll, as the forge cards
		// are: it opens the keychain and reaches the network.
		staleTime: 0,
		refetchOnMount: 'always',
		refetchOnWindowFocus: false,
		retry: false,
	});
	const [key, setKey] = useState('');
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<string | null>(null);
	const [chosen, setChosen] = useState<boolean | null>(null);

	const status = query.data;
	// The first read has nothing to act on. A later one is only a refresh, and a
	// keychain slow to answer it must not hold Disconnect.
	const waiting = busy || query.isPending;
	const problem = `settings-linear-${failure ? 'error' : 'problem'}`;
	const badge = status ? STATE_BADGE[status.state] : null;
	// Open by itself when there is something to do or to know: no connection, one
	// that broke, or a key that is not encrypted.
	const needsYou = status !== undefined && (status.state !== 'connected' || onDisk(status));
	const takesKey =
		status !== undefined && status.state !== 'connected' && status.state !== 'unreachable';

	async function run(action: () => Promise<LinearStatus>) {
		// Your click settles it: the card does not fold itself over the answer.
		setChosen(true);
		setBusy(true);
		setFailure(null);
		try {
			return await action();
		} catch (e) {
			setFailure(formatError(e));
			return null;
		} finally {
			setBusy(false);
		}
	}

	/** What else depends on there being a connection: the Issues tab, and whether
	 *  a project that chose no tracker has one (F34). */
	function connectionChanged() {
		void queryClient.invalidateQueries({ queryKey: queryKeys.defaultTracker() });
		// Removed and not invalidated: these are issues of the workspace before.
		queryClient.removeQueries({ queryKey: queryKeys.issueSearches() });
		void queryClient.invalidateQueries({ queryKey: queryKeys.issues() });
	}

	/** The answer to a click, over any read still on its way: that one was asked
	 *  before the click changed what it reports. */
	async function settle(answer: LinearStatus) {
		await queryClient.cancelQueries({ queryKey: queryKeys.linear() });
		queryClient.setQueryData(queryKeys.linear(), answer);
		connectionChanged();
		// The control that had focus is gone with the state it belonged to.
		document.getElementById('settings-integration-linear-toggle')?.focus();
	}

	async function connect(e: FormEvent) {
		e.preventDefault();
		if (waiting || key.trim() === '') return;
		const answer = await run(() => cmd.linearConnect(key));
		if (!answer) return;
		if (answer.state !== 'connected') {
			// Nothing was stored, so the card keeps saying what it said.
			setFailure(answer.message);
			return;
		}
		setKey('');
		await settle(answer);
	}

	async function disconnect() {
		const answer = await run(() => cmd.linearDisconnect());
		if (answer) await settle(answer);
	}

	async function checkAgain() {
		// A refusal from before says nothing about what is found now.
		setFailure(null);
		const { data } = await query.refetch();
		if (data?.state !== 'connected') return;
		setKey('');
		connectionChanged();
	}

	return (
		<IntegrationCard
			id="linear"
			icon={IconLinear}
			name="Linear"
			provides="Issues"
			open={chosen ?? needsYou}
			onOpen={setChosen}
			badge={
				badge && (
					<span
						data-testid="settings-linear-state"
						className={`rounded px-1 py-px text-xs uppercase tracking-wide ${badge.tone}`}
					>
						{badge.label}
					</span>
				)
			}
		>
			{!status && (
				<p className="py-2.5 text-muted-foreground text-xs">
					{query.error ? formatError(query.error) : 'Asking Linear…'}
				</p>
			)}

			{status?.workspaceName && (
				<SettingRow
					label="Workspace"
					description={`${status.workspaceName} (linear.app/${status.workspaceKey}), signed in as ${status.userName}`}
				>
					<Button
						variant="outline"
						size="sm"
						data-testid="settings-linear-disconnect"
						disabled={waiting}
						onClick={() => void disconnect()}
					>
						Disconnect
					</Button>
				</SettingRow>
			)}

			{status && onDisk(status) && (
				<p
					data-testid="settings-linear-unencrypted"
					className="flex gap-1.5 py-2.5 text-muted-foreground text-xs"
				>
					<TriangleAlert className="size-3.5 shrink-0" aria-hidden />
					<span>
						This system has no keychain factorai can use, so the key is unencrypted in a file only
						your user can read. To move it, install GNOME Keyring or KWallet, check that it has a
						default keyring, then disconnect and connect again.
					</span>
				</p>
			)}

			{status?.message && (
				<div className="flex items-start justify-between gap-6 py-2.5">
					<p
						id="settings-linear-problem"
						role="alert"
						data-testid="settings-linear-problem"
						className="min-w-0 text-destructive text-xs"
					>
						{status.message}
					</p>
					{status.state !== 'notConnected' && (
						<Button
							variant="outline"
							size="sm"
							className="shrink-0"
							disabled={busy || query.isFetching}
							onClick={() => void checkAgain()}
						>
							<RefreshCw className={query.isFetching ? 'animate-spin' : undefined} aria-hidden />
							Check again
						</Button>
					)}
				</div>
			)}

			{takesKey && (
				<form onSubmit={(e) => void connect(e)}>
					<SettingRow
						label="Personal API key"
						htmlFor="settings-linear-key"
						description={`Create one in Linear, under Security & access. The Read permission is enough. ${KEY_STORAGE}`}
						stacked
					>
						<div className="flex gap-2">
							<Input
								id="settings-linear-key"
								data-testid="settings-linear-key"
								type="password"
								placeholder="lin_api_…"
								spellCheck={false}
								autoComplete="off"
								className="font-mono text-xs"
								aria-invalid={failure !== null || undefined}
								aria-describedby={failure || status.message ? problem : undefined}
								value={key}
								onChange={(e) => setKey(e.target.value)}
							/>
							<Button
								type="submit"
								data-testid="settings-linear-connect"
								disabled={waiting || key.trim() === ''}
							>
								{busy ? 'Checking…' : 'Connect'}
							</Button>
						</div>
						{failure && (
							<p
								id="settings-linear-error"
								role="alert"
								data-testid="settings-linear-error"
								className="text-destructive text-xs"
							>
								{failure}
							</p>
						)}
						<Button
							type="button"
							variant="link"
							size="sm"
							className="h-auto p-0"
							onClick={() => openOutside(LINEAR_KEYS_URL)}
						>
							Create a key
							<ExternalLink aria-hidden />
						</Button>
					</SettingRow>
				</form>
			)}

			{failure && !takesKey && (
				<p
					role="alert"
					data-testid="settings-linear-error"
					className="py-2.5 text-destructive text-xs"
				>
					{failure}
				</p>
			)}
		</IntegrationCard>
	);
}

/** Connected, or once connected, with the key in the private file (ADR-0094). */
function onDisk(status: LinearStatus) {
	return status.storage === 'file';
}
