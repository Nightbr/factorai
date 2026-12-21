import {
	Button,
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from '@factorai/ui';
import { useAddProject } from '@hooks/useAddProject';
import { formatError } from '@lib/errors';
import { queryKeys } from '@lib/queryKeys';
import { cmd, events, terminalDelivery } from '@lib/tauri';
import { distro } from '@lib/wsl';
import { useAddProjectStore } from '@store/addProjectStore';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ChevronDown, ExternalLink } from 'lucide-react';
import { useEffect, useState } from 'react';

/** Opening a distribution creates its own workspace window. The original
 *  window keeps its sessions, drafts and Windows project list (ADR-0087). */
export function WindowsHost() {
	if (distro) {
		return (
			<span className="max-w-48 truncate text-muted-foreground text-sm" title={distro}>
				WSL · {distro}
			</span>
		);
	}
	return <HostMenu />;
}

function HostMenu() {
	const [open, setOpen] = useState(false);
	const folder = useAddProjectStore((s) => s.wslFolder);
	const setFolder = useAddProjectStore((s) => s.setWslFolder);
	const hosts = useQuery({
		queryKey: queryKeys.wslHosts(),
		queryFn: cmd.listWslHosts,
		enabled: open,
		staleTime: 0,
		retry: false,
	});
	const launch = useMutation({
		mutationFn: ({ name, project }: { name: string; project: string | null }) =>
			cmd.openWslHost(name, project),
		onSuccess: () => setFolder(null),
	});
	return (
		<>
			<DropdownMenu open={open} onOpenChange={setOpen}>
				<DropdownMenuTrigger asChild>
					<Button
						size="sm"
						variant="quiet"
						title="Open a WSL workspace"
						disabled={launch.isPending}
					>
						{launch.isPending ? 'Opening…' : 'Windows'}
						<ChevronDown className="size-3.5 -translate-y-px" />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start" className="max-w-80">
					<DropdownMenuLabel>New WSL window</DropdownMenuLabel>
					{hosts.isPending ? (
						<DropdownMenuItem disabled>Looking for distributions…</DropdownMenuItem>
					) : hosts.error ? (
						<p role="alert" className="px-2 py-1 text-destructive text-sm">
							{formatError(hosts.error)}
						</p>
					) : hosts.data.length === 0 ? (
						<DropdownMenuItem disabled>No WSL distributions found</DropdownMenuItem>
					) : (
						hosts.data.map((name) => (
							<DropdownMenuItem key={name} onSelect={() => launch.mutate({ name, project: null })}>
								<span className="flex-1 truncate">{name}</span>
								<ExternalLink className="ml-2 size-3.5 text-muted-foreground" />
							</DropdownMenuItem>
						))
					)}
				</DropdownMenuContent>
			</DropdownMenu>
			<Dialog
				open={Boolean(folder || launch.error)}
				onOpenChange={(next) => {
					if (!next && !launch.isPending) {
						setFolder(null);
						launch.reset();
					}
				}}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>{folder ? `Open in ${folder.distro}?` : 'Could not open WSL'}</DialogTitle>
						<DialogDescription>
							{folder && (
								<>
									This opens a new WSL window and adds{' '}
									<code className="break-all">{folder.path}</code> to its workspace. The
									distribution will start if needed.
								</>
							)}
							{launch.error && (
								<span role="alert" className="block text-destructive">
									{formatError(launch.error)}
								</span>
							)}
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<Button
							variant="outline"
							disabled={launch.isPending}
							onClick={() => {
								setFolder(null);
								launch.reset();
							}}
						>
							{folder ? 'Cancel' : 'Close'}
						</Button>
						{folder && (
							<Button
								disabled={launch.isPending}
								onClick={() => launch.mutate({ name: folder.distro, project: folder.path })}
							>
								Open in WSL
							</Button>
						)}
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}

/** Keep the view and drafts on disconnect. The backend reloads the webview
 *  only after a successful, explicitly requested reconnect. */
export function WslConnection() {
	const [error, setError] = useState<string | null>(null);
	const [confirming, setConfirming] = useState(false);
	const reconnect = useMutation({
		mutationFn: cmd.reconnectHost,
		onError: (e) => setError(formatError(e)),
	});
	const add = useAddProject();

	useEffect(() => {
		let live = true;
		function disconnected(reason: string) {
			if (!live) return;
			live = false;
			terminalDelivery.disconnect();
			setError(reason);
		}
		// Subscribe before asking for the latched failure to close the startup race.
		const subscription = events.onHostDisconnected(disconnected);
		void subscription
			.then(() => cmd.hostError())
			.then((reason) => {
				if (!live) return;
				if (reason) {
					disconnected(reason);
					return;
				}
				const project = window.__FACTORAI_PROJECT__;
				if (project && !sessionStorage.getItem('factorai.projectOpened')) {
					sessionStorage.setItem('factorai.projectOpened', '1');
					void add(project);
				}
			})
			.catch((e) => {
				if (live) setError(formatError(e));
			});
		return () => {
			live = false;
			void subscription.then(
				(unlisten) => unlisten(),
				() => {},
			);
		};
	}, [add]);

	if (!error) return null;
	return (
		<div
			role="alert"
			className="flex h-9 shrink-0 items-center gap-2 border-b border-border bg-card px-3 text-sm"
		>
			<span className="shrink-0 text-destructive">WSL disconnected</span>
			<span className="min-w-0 flex-1 truncate" title={error}>
				{error}
			</span>
			<Button
				size="sm"
				variant="outline"
				disabled={reconnect.isPending}
				onClick={() => setConfirming(true)}
			>
				{reconnect.isPending ? 'Reconnecting…' : 'Reconnect'}
			</Button>
			<Dialog open={confirming} onOpenChange={setConfirming}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Reconnect to {distro}?</DialogTitle>
						<DialogDescription>
							Reconnecting starts the distribution if needed and reloads this window. Copy any
							unsaved edits first.
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<Button variant="outline" onClick={() => setConfirming(false)}>
							Cancel
						</Button>
						<Button
							onClick={() => {
								setConfirming(false);
								reconnect.mutate();
							}}
						>
							Reconnect and reload
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</div>
	);
}
