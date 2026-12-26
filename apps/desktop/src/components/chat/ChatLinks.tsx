import { Button } from '@factorai/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Image as ImageIcon } from 'lucide-react';
import { createContext, useContext, type ReactNode } from 'react';
import { FileIcon } from '@components/files/FileIcon';
import { ReplyLink } from '@components/session/UnreadReply';
import { parsePosition, useFileViewer } from '@hooks/useFileViewer';
import { useRevealInTree } from '@hooks/useRevealInTree';
import { toastFailure } from '@lib/errorToast';
import {
	basename,
	isWindowsPath,
	isWithin,
	relativeToRoot,
	resolvePath,
	samePath,
} from '@lib/paths';
import { chatDirectory } from './chatDirectory';

interface Target {
	path: string;
	line?: number;
}

const Links = createContext<{ root: string; open: (target: Target) => void } | null>(null);

export function ChatLinks({ root, children }: { root: string | null; children: ReactNode }) {
	const viewer = useFileViewer();
	const reveal = useRevealInTree(root);
	const client = useQueryClient();

	async function open({ path, line }: Target) {
		if (!root) return;
		try {
			const relative = relativeToRoot(path, root);
			if (relative === '.') return reveal(root);
			const parts = relative.split(isWindowsPath(root) ? /[\\/]/ : '/');
			if (parts.length > 24) throw new Error('Open this path from the tree.');
			const dir = await chatDirectory(client, root, parts.slice(0, -1).join('/'));
			const entry = dir.find((item) => samePath(path, item.path));
			if (!entry) throw new Error('This path is not available in the checkout.');
			if (entry.isDir) reveal(path);
			else viewer.open(path, { line });
		} catch (error) {
			toastFailure('Could not open reference', error);
		}
	}
	return <Links.Provider value={root ? { root, open } : null}>{children}</Links.Provider>;
}

// Both quoted paths emitted by send_chat and Markdown links can carry a
// 1-based position. Only user gestures consult the filesystem (F3).
function targetOf(raw: string, root: string, markdown: boolean): Target | null {
	const suffix = /(?:#L|:)(\d+)(?:-L?\d+)?$/.exec(raw);
	let name = suffix ? raw.slice(0, suffix.index) : raw;
	try {
		if (markdown) name = decodeURIComponent(name);
		else if (name.startsWith('"')) {
			const parsed: unknown = JSON.parse(name);
			if (typeof parsed !== 'string') return null;
			name = parsed;
		}
	} catch {
		return null;
	}
	// Unlike a token in terminal output, a standalone @ reference or a
	// Markdown link has explicit boundaries. It can name "src" or "My notes".
	if (
		!name ||
		name.startsWith('//') ||
		(markdown && /^[?#]/.test(raw)) ||
		(!isWindowsPath(name) && /^[a-z][a-z0-9+.-]*:/i.test(name))
	)
		return null;
	const path = resolvePath(root, name);
	return isWithin(path, root) ? { path, line: parsePosition(suffix?.[1]) } : null;
}

/** A file a tool call names, when it is inside the checkout. Naming it reads
 *  nothing from disk: only `open` does (F3). */
export function useChatFile(name: string | null, line?: number) {
	const links = useContext(Links);
	if (!links || !name) return null;
	const { root, open } = links;
	const path = resolvePath(root, name);
	if (!isWithin(path, root) || samePath(path, root)) return null;
	return { relative: relativeToRoot(path, root), open: () => open({ path, line }) };
}

export function ChatLink({ href, children }: { href?: string; children?: ReactNode }) {
	const links = useContext(Links);
	if (!links || !href || /^(https?|mailto):/i.test(href))
		return <ReplyLink href={href}>{children}</ReplyLink>;
	const target = targetOf(href, links.root, true);
	if (!target) return <span>{children}</span>;
	return (
		<Button
			variant="link"
			className="inline h-auto max-w-full whitespace-normal p-0 text-left font-normal underline"
			title={href}
			onClick={() => links.open(target)}
		>
			{children}
		</Button>
	);
}

export function UserMessage({ text, imageCount = 0 }: { text: string; imageCount?: number }) {
	const links = useContext(Links);
	// Only replace the leading CLI markers when the transcript confirms
	// the same number of attached images. Literal examples stay intact.
	const prefix = imageCount ? /^(?:\[Image #\d+\][ \t]*)+/.exec(text)?.[0] : null;
	const images = prefix && prefix.split('[Image #').length === imageCount + 1 ? imageCount : 0;
	const lines = (images && prefix ? text.slice(prefix.length) : text).split('\n');
	const files: { label: string; target: Target }[] = [];
	while (links && lines.length && files.length < 32) {
		const label = lines[lines.length - 1];
		if (!/^@(?:"[^\n]+"(?:#L[\d-]+)?|\S+)$/.test(label)) break;
		const target = targetOf(label.slice(1), links.root, false);
		if (!target || files.some((file) => file.label === label)) break;
		files.unshift({ target, label });
		lines.pop();
	}
	return (
		<>
			{images > 0 && (
				<span className="inline-flex items-center gap-1.5 rounded border border-border bg-card px-1.5 py-0.5 text-xs text-secondary-foreground">
					<ImageIcon className="size-3.5" aria-hidden />
					{images === 1 ? '1 image' : `${images} images`}
				</span>
			)}
			{lines.some(Boolean) && (
				<p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{lines.join('\n')}</p>
			)}
			{links && files.length > 0 && (
				<div className="mt-1 flex flex-wrap gap-1">
					{files.map(({ target, label }) => (
						<Button
							key={label}
							variant="ghost"
							size="sm"
							className="h-6 max-w-full gap-1.5 border border-border bg-card px-1.5 font-mono text-xs font-normal"
							title={target.path}
							onClick={() => links.open(target)}
						>
							<FileIcon fileName={basename(target.path)} />
							<span className="truncate">{label}</span>
						</Button>
					))}
				</div>
			)}
		</>
	);
}
