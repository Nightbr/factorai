import { Button, IconButton, cn } from '@factorai/ui';
import { X } from 'lucide-react';
import { FileIcon } from '@components/files/FileIcon';
import { useRevealInTree } from '@hooks/useRevealInTree';
import { useFileViewer } from '@hooks/useFileViewer';
import { toastFailure } from '@lib/errorToast';
import { CHIP_SHAPE } from '@lib/gitGraph';
import { basename, isWindowsPath, isWithin, relativeToRoot, resolvePath } from '@lib/paths';
import { isChatImage } from '@lib/chatImages';
import { AttachedImage, type useImagePreviews } from './AttachedImage';
import { cmd } from '@lib/tauri';
import { hostFolder } from '@lib/wsl';
import { type Draft, useChatStore } from '@store/chatStore';

// The picker is native even for WSL (ADR-0098). Rust checks the actual
// target again on send, including symlinks and linked worktrees (F20).
export function stagePickedFiles(id: string, root: string, paths: string[]) {
	const mentions = paths.map((picked) => {
		const path = hostFolder(picked, false);
		if (
			!isWithin(path, root) &&
			(path.startsWith('/') || isWindowsPath(path)) &&
			!path.split(/[\\/]/).includes('..') &&
			isChatImage({ path })
		)
			return { path, externalImage: true };
		if (!isWithin(path, root) || !isWithin(resolvePath(root, path), root))
			throw new Error('Choose files inside the current checkout.');
		return { path };
	});
	useChatStore.getState().attach(id, mentions);
}

export function AttachedFiles({
	sessionId,
	root,
	draft,
	previews,
}: {
	sessionId: string;
	root: string | null;
	draft: Draft;
	previews: ReturnType<typeof useImagePreviews>;
}) {
	const viewer = useFileViewer();
	const reveal = useRevealInTree(root);
	async function preview(path: string, line?: number) {
		try {
			const [kind] = await cmd.pathKinds([path]);
			if (kind === 'missing') throw new Error('This file is no longer available.');
			if (kind === 'directory') return reveal(path);
			viewer.open(path, { line });
		} catch (error) {
			toastFailure('Could not preview attachment', error);
		}
	}
	return (
		<ul
			aria-label="Attached references"
			className="flex max-h-32 flex-wrap items-center gap-1.5 overflow-y-auto p-1"
		>
			{draft.mentions.map((item, index) => {
				const { path, lineStart, lineEnd } = item;
				const lines = lineStart
					? `#L${lineStart}${lineEnd !== lineStart ? `-${lineEnd}` : ''}`
					: '';
				const label = item.externalImage
					? basename(path)
					: relativeToRoot(path, root ?? '') + lines;
				return (
					<li
						key={JSON.stringify([path, lines])}
						className={cn(
							CHIP_SHAPE,
							'max-w-full border-border bg-secondary text-secondary-foreground',
						)}
					>
						{isChatImage(item) ? (
							<AttachedImage item={item} preview={previews.get(path) ?? 'loading'} />
						) : (
							<Button
								variant="quiet"
								size="sm"
								className="h-5 min-w-0 gap-1 px-0 font-mono text-xs font-normal text-secondary-foreground"
								title={path + lines}
								onClick={() => void preview(path, lineStart)}
							>
								<FileIcon fileName={basename(path)} />
								<span className="truncate">{label}</span>
							</Button>
						)}
						<IconButton
							title="Remove attachment"
							aria-label={`Remove ${label}`}
							disabled={draft.pending}
							onClick={() =>
								useChatStore
									.getState()
									.edit(sessionId, { mentions: draft.mentions.filter((_, i) => i !== index) })
							}
						>
							<X />
						</IconButton>
					</li>
				);
			})}
		</ul>
	);
}
