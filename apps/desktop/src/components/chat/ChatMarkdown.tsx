import type { ChatRow } from '@factorai/types';
import { IconButton, cn } from '@factorai/ui';
import { Copy } from 'lucide-react';
import { useMemo } from 'react';
import Markdown, { type Components } from 'react-markdown';
import { REMARK_PLUGINS, REPLY_COMPONENTS } from '@components/session/UnreadReply';
import { HighlightedCode } from '@components/viewer/HighlightedCode';
import { MARKDOWN_PROSE } from '@components/viewer/prose';
import { ChatLink } from './ChatLinks';
import { Reply, ReplyImages } from './ReplyImages';
import { copy } from './copy';
import { placeImages } from './placeImages';

const components: Components = {
	...REPLY_COMPONENTS,
	a: ChatLink,
	figure: ({ node }) => <ReplyImages places={node?.properties.dataImages} />,
	pre: ({ node, children }) => {
		const code = node?.children[0];
		const names = code?.type === 'element' ? code.properties.className : null;
		const label = Array.isArray(names)
			? names.find((name) => String(name).startsWith('language-'))
			: null;
		const language = label ? String(label).slice('language-'.length) : null;
		const text = code?.type === 'element' ? code.children[0] : null;
		return (
			<figure className="not-prose my-2 overflow-hidden rounded-md border border-border bg-card">
				<figcaption className="flex h-7 items-center justify-between gap-2 border-b border-border bg-secondary/40 px-2.5 text-xs text-muted-foreground">
					<span className="truncate font-mono">{language ?? 'Code'}</span>
					<IconButton
						title="Copy code"
						aria-label="Copy code"
						onClick={(event) =>
							copy(event.currentTarget.closest('figure')?.querySelector('pre')?.textContent ?? '')
						}
					>
						<Copy />
					</IconButton>
				</figcaption>
				<pre className="m-0 overflow-x-auto px-3 py-2 text-xs leading-relaxed text-secondary-foreground">
					{text?.type === 'text' ? (
						<code>
							<HighlightedCode source={text.value} language={language} />
						</code>
					) : (
						children
					)}
				</pre>
			</figure>
		);
	},
};

/** Prose an agent wrote: its replies, and a sub-agent's report (F3). */
export function ChatMarkdown({ text, images }: { text: string; images?: ChatRow['images'] }) {
	return (
		<div
			className={cn(
				MARKDOWN_PROSE,
				'max-w-none overflow-x-auto [overflow-wrap:anywhere] prose-p:whitespace-pre-line prose-headings:text-sm prose-pre:text-xs prose-code:text-xs prose-p:my-2 prose-pre:my-2 prose-ul:my-2 prose-ol:my-2 [&>:first-child]:mt-0 [&>:last-child]:mb-0',
			)}
		>
			<Markdown
				remarkPlugins={REMARK_PLUGINS}
				rehypePlugins={images && [[placeImages, images]]}
				components={components}
			>
				{text}
			</Markdown>
		</div>
	);
}

/** A reply, with the images it names under the blocks that name them (F3,
 *  ADR-0125). A sub-agent's report shows none: its reader is the agent. */
export function ReplyMarkdown({ sessionId, row }: { sessionId: string; row: ChatRow }) {
	const { key, text, images } = row;
	const reply = useMemo(
		() => (images ? { sessionId, rowKey: key, images } : null),
		[sessionId, key, images],
	);
	return (
		<Reply.Provider value={reply}>
			<ChatMarkdown text={text} images={images} />
		</Reply.Provider>
	);
}
