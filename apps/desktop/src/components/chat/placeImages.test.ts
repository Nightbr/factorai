import { describe, expect, it } from 'vitest';
import { type HastNode, placeImages } from './placeImages';

const text = (value: string): HastNode => ({ type: 'text', value });
const el = (tagName: string, children: HastNode[], properties = {}): HastNode => ({
	type: 'element',
	tagName,
	properties,
	children,
});
const code = (value: string) => el('code', [text(value)]);

/** The reply's blocks by tag, with a figure as the places it holds. */
function placed(children: HastNode[], paths: string[]) {
	const tree: HastNode = { type: 'root', children };
	placeImages(paths.map((path, index) => ({ path, index })))(tree);
	return tree.children?.map((node) =>
		node.tagName === 'figure' ? node.properties?.dataImages : node.tagName,
	);
}

describe('placeImages', () => {
	it('puts an image under the block that names it', () => {
		const blocks = [
			el('p', [text('Marked: '), code('/tmp/a.png')]),
			el('ul', [el('li', [code('/tmp/b.png')]), el('li', [code('/tmp/c.png')])]),
			el('p', [text('Check it first.')]),
		];
		expect(placed(blocks, ['/tmp/a.png', '/tmp/b.png', '/tmp/c.png'])).toEqual([
			'p',
			[0],
			'ul',
			[1, 2],
			'p',
		]);
	});

	it('finds the target of a link and of an image, escaped or not', () => {
		const blocks = [
			el('p', [el('a', [text('after')], { href: 'out/my%20after.png' })]),
			el('p', [el('img', [], { src: '/tmp/100%.png' })]),
		];
		expect(placed(blocks, ['out/my after.png', '/tmp/100%.png'])).toEqual(['p', [0], 'p', [1]]);
	});

	it('passes over a code block, and keeps an image no block names', () => {
		const blocks = [el('pre', [code('open /tmp/a.png')]), el('p', [code('/tmp/a.png')])];
		expect(placed(blocks, ['/tmp/a.png', '/tmp/z.png'])).toEqual(['pre', 'p', [0], [1]]);
	});
});
