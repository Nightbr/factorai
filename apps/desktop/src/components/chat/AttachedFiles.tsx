import type { ChatMention } from '@factorai/types';
import { Button, IconButton, cn } from '@factorai/ui';
import { X } from 'lucide-react';
import { FileIcon } from '@components/files/FileIcon';
import { useRevealInTree } from '@hooks/useRevealInTree';
import { useFileViewer } from '@hooks/useFileViewer';
import { toastFailure } from '@lib/errorToast';
import { CHIP_SHAPE } from '@lib/gitGraph';
import { basename, isWindowsPath, isWithin, relativeToRoot } from '@lib/paths';
import { isChatImage } from '@lib/chatImages';
import { AttachedImage, type useImagePreviews } from './AttachedImage';
import { cmd } from '@lib/tauri';
import { hostFolder } from '@lib/wsl';
import { type Draft, useChatStore } from '@store/chatStore';

// The human named these in the OS's own picker or by a drop, so they may be
// outside the checkout (ADR-0120). The picker is native even for WSL
// (ADR-0098). Rust checks the actual target again on send.
export function stagePickedFiles(id: string, root: string, paths: string[]) {
	const mentions = paths.map((picked) => {
		const path = hostFolder(picked, false);
		if (!(path.startsWith('/') || isWindowsPath(path)) || path.split(/[\\/]/).includes('..'))
			throw new Error(`Cannot attach ${path}`);
		return isWithin(path, root) ? { path } : { path, external: true };
	});
	useChatStore.getState().attach(id, mentions);
}

/** The images of a paste, or none when it should go in as text. An app that
 *  copies text can add a picture of it, so text wins. */
export function pastedImages(data: DataTransfer) {
	if (data.getData('text/plain')) return [];
	// The clipboard can offer one picture in several formats, and the webview
	// calls each of them "image". Files keep their own names.
	let picture = false;
	return Array.from(data.files).filter((file) => {
		if (!file.type.startsWith('image/')) return false;
		if (!/^image\.\w+$/.test(file.name)) return true;
		const first = !picture;
		picture = true;
		return first;
	});
}

/** Stage images from the clipboard. The CLI loads an image from a path, so
 *  each one becomes a file first (ADR-0109). */
export async function stagePastedImages(id: string, images: File[]) {
	const mentions = [];
	for (const image of images) {
		// Refuse before reading. Rust checks the format and the size again.
		if (image.size > 8 * 1024 * 1024)
			throw new Error('Paste a PNG, JPEG or WebP image up to 8 MiB.');
		mentions.push({ path: await cmd.savePastedImage(await base64Of(image)), external: true });
	}
	useChatStore.getState().attach(id, mentions);
}

function base64Of(blob: Blob) {
	return new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
		reader.onerror = () => reject(new Error('Could not read the clipboard image.'));
		reader.readAsDataURL(blob);
	});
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
	async function preview({ path, lineStart: line, external }: ChatMention) {
		try {
			const [kind] = await cmd.pathKinds([path]);
			if (kind === 'missing') throw new Error('This file is no longer available.');
			if (kind === 'directory') {
				// The tree holds only the checkout.
				return external ? await cmd.revealInFileManager(path) : reveal(path);
			}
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
				const { path, lineStart, lineEnd, external } = item;
				const lines = lineStart
					? `#L${lineStart}${lineEnd !== lineStart ? `-${lineEnd}` : ''}`
					: '';
				const label = (external ? basename(path) : relativeToRoot(path, root ?? '')) + lines;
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
								onClick={() => void preview(item)}
							>
								<FileIcon fileName={basename(path)} />
								<span className="truncate">{label}</span>
								{external && (
									<span className="shrink-0 font-sans text-muted-foreground">
										· Outside project
									</span>
								)}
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
