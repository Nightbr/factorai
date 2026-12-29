import type { ChatReplyImage } from '@factorai/types';

/** As much of a hast node as this reads. `@types/hast` is react-markdown's. */
export interface HastNode {
	type: string;
	tagName?: string;
	value?: string;
	properties?: Record<string, unknown>;
	children?: HastNode[];
}

/** The backend reads a link's target as a path, and Markdown keeps it a URL. */
function unescaped(url: string): string {
	try {
		return decodeURIComponent(url);
	} catch {
		return url;
	}
}

function names(node: HastNode, path: string): boolean {
	// The backend looks for none in a code block either.
	if (node.tagName === 'pre') return false;
	if (node.value?.includes(path)) return true;
	const { href, src } = node.properties ?? {};
	if ([href, src].some((url) => typeof url === 'string' && unescaped(url).includes(path)))
		return true;
	return node.children?.some((child) => names(child, path)) ?? false;
}

/** A rehype plugin that puts a `figure` under each block of a reply that names
 *  images, with their places in `images` (F3, ADR-0125). Markdown makes no
 *  `figure` of its own. One that no block names goes at the end. */
export function placeImages(images: ChatReplyImage[]) {
	return (tree: HastNode) => {
		const blocks = tree.children ?? [];
		const under = new Map<HastNode | undefined, number[]>();
		images.forEach(({ path }, i) => {
			const block = blocks.find((node) => names(node, path));
			under.set(block, [...(under.get(block) ?? []), i]);
		});
		const figure = (block?: HastNode): HastNode[] => {
			const dataImages = under.get(block);
			if (!dataImages) return [];
			return [{ type: 'element', tagName: 'figure', properties: { dataImages }, children: [] }];
		};
		tree.children = [...blocks.flatMap((block) => [block, ...figure(block)]), ...figure()];
	};
}
