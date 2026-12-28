import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';

/**
 * Writing the guide's images (ADR-0066).
 *
 * Every image is taken at device scale 2 and named `<page>-<subject>@2x`, and
 * the site's `Shot` component displays it at half its pixel size — so the
 * app's type is as sharp on the page as it is in the window.
 */
export const OUT = resolve(__dirname, '../../assets/images/guide');

export interface Box {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** The union of some elements' boxes, grown by `pad` CSS pixels and kept
 *  inside the viewport. What a crop of "this part of the app" is. */
export async function around(targets: Locator[], pad = 12): Promise<Box> {
	const boxes: Box[] = [];
	for (const t of targets) {
		const b = await t.boundingBox();
		if (!b) throw new Error(`nothing on screen for ${t}`);
		boxes.push(b);
	}
	const page = targets[0].page();
	const vp = page.viewportSize() ?? { width: 1440, height: 900 };
	const x = Math.max(0, Math.min(...boxes.map((b) => b.x)) - pad);
	const y = Math.max(0, Math.min(...boxes.map((b) => b.y)) - pad);
	const right = Math.min(vp.width, Math.max(...boxes.map((b) => b.x + b.width)) + pad);
	const bottom = Math.min(vp.height, Math.max(...boxes.map((b) => b.y + b.height)) + pad);
	return { x, y, width: right - x, height: bottom - y };
}

/** The side panel from its tabs down to the end of `content`, without the empty
 *  height under it. */
export async function panelDownTo(page: Page, content: Locator): Promise<Box> {
	const panel = await around([page.getByTestId('file-tree-panel')], 0);
	const end = await around([content], 12);
	return { ...panel, height: Math.min(panel.height, end.y + end.height - panel.y) };
}

/** A still: `name` is `<page>-<subject>`, and the file gets `@2x.png`. */
export async function shot(page: Page, name: string, clip?: Box): Promise<string> {
	mkdirSync(OUT, { recursive: true });
	const path = join(OUT, `${name}@2x.png`);
	await page.mouse.move(-10, -10).catch(() => undefined);
	await page.screenshot({ path, clip, animations: 'disabled', caret: 'hide' });
	return path;
}

/** Where the README's whole-window pictures go (ADR-0071). */
export const README_OUT = resolve(__dirname, '../../assets/images');

/**
 * A README picture: the whole 1440×900 window, at device scale 2, as
 * `assets/images/factorai-<subject>.png` (ADR-0071). Taken from the same
 * state a guide shot is, so the README and the guide show one world.
 */
export async function windowShot(page: Page, subject: string): Promise<string> {
	const path = join(README_OUT, `factorai-${subject}.png`);
	await page.mouse.move(-10, -10).catch(() => undefined);
	await page.screenshot({ path, animations: 'disabled', caret: 'hide' });
	return path;
}

/** Open every group and project in the sidebar, from its sort menu. */
export async function expandProjects(page: Page): Promise<void> {
	await page.getByRole('button', { name: 'Sort and expand projects' }).click();
	await page.getByRole('menuitem', { name: 'Expand all' }).click();
}

/** Write `text` into the terminal with PTY id `id`, as the agent's output. */
export async function agentWrites(page: Page, id: string, text: string): Promise<void> {
	await page.evaluate(
		({ id, text }) =>
			window.__FACTORAI_EMIT__?.('terminal:data', {
				id,
				bytesB64: btoa(unescape(encodeURIComponent(text))),
			}),
		{ id, text: text.replace(/\n/g, '\r\n') },
	);
}

/** Frames of one fixed clip, each held for as long as the step deserves. */
class Frames {
	protected readonly dir = mkdtempSync(join(tmpdir(), 'factorai-frames-'));
	private readonly frames: { file: string; holdMs: number }[] = [];

	constructor(
		protected readonly page: Page,
		private readonly clip: Box,
	) {}

	/** Capture the clip now and hold it for `holdMs`. */
	async frame(holdMs: number): Promise<void> {
		const file = join(this.dir, `f${String(this.frames.length).padStart(4, '0')}.png`);
		await this.page.screenshot({ path: file, clip: this.clip, caret: 'hide' });
		this.frames.push({ file, holdMs });
	}

	/** The sequence as ffmpeg's concat input. */
	protected input(): string[] {
		// The concat demuxer takes a duration per file, and needs the last file
		// named twice for its duration to count.
		const last = this.frames.at(-1);
		if (!last) throw new Error('nothing was captured');
		const list = [
			...this.frames.flatMap((f) => [`file '${f.file}'`, `duration ${f.holdMs / 1000}`]),
			`file '${last.file}'`,
		].join('\n');
		const listFile = join(this.dir, 'frames.txt');
		writeFileSync(listFile, list);
		return ['-f', 'concat', '-safe', '0', '-i', listFile];
	}

	/** The last frame's file. */
	protected last(): string {
		const last = this.frames.at(-1);
		if (!last) throw new Error('nothing was captured');
		return last.file;
	}

	protected encode(args: string[]): void {
		mkdirSync(OUT, { recursive: true });
		execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args]);
	}

	protected clean(): void {
		rmSync(this.dir, { recursive: true, force: true });
	}
}

/**
 * An animated flow, as a GIF.
 *
 * Frames are screenshots of one fixed clip, each held for as long as the
 * step deserves, rather than a video: a still per state is crisp at scale 2,
 * a handful of frames is small, and nothing depends on a recording's timing.
 * ffmpeg builds one palette for the whole sequence so the colours do not
 * shimmer between frames.
 */
export class Gif extends Frames {
	/** Encode to `<name>@2x.gif` in the guide's directory, looping forever. */
	save(name: string): string {
		const out = join(OUT, `${name}@2x.gif`);
		this.encode([
			...this.input(),
			'-vf',
			'split[a][b];[a]palettegen=stats_mode=full:max_colors=128[p];[b][p]paletteuse=dither=none',
			'-fps_mode',
			'vfr',
			'-loop',
			'0',
			out,
		]);
		this.clean();
		return out;
	}
}

/**
 * A flow over several steps, as a film for the site's `Film` component
 * (ADR-0124). Made of held frames like a `Gif`, for the same reasons, but it
 * can have hundreds of them: typing, a clock, a menu that opens.
 *
 * The page's clock is stopped, and each frame moves it on by the time the
 * frame is held. So a counter on screen agrees with the film, and a slow
 * computer makes the same film as a fast one.
 */
export class Film extends Frames {
	/** Stop the page's clock. `page.clock.install` has to come before `goto`. */
	async start(): Promise<void> {
		await this.page.clock.pauseAt(await this.page.evaluate(() => Date.now() + 1000));
	}

	override async frame(holdMs: number): Promise<void> {
		await super.frame(holdMs);
		await this.page.clock.runFor(holdMs);
	}

	/** Hold the picture, with what moves by itself still moving. */
	async hold(ms: number): Promise<void> {
		for (let left = ms; left > 0; left -= 250) await this.frame(Math.min(250, left));
	}

	/** Type into a field, a few letters a frame. */
	async type(field: Locator, text: string): Promise<void> {
		for (let i = 0; i < text.length; i += 2) {
			await field.pressSequentially(text.slice(i, i + 2));
			await this.frame(70);
		}
	}

	/** Encode to `<name>@2x.mp4` and `.webm`, with the last frame as the poster
	 *  a reader who asked for less motion sees. */
	save(name: string): void {
		const out = join(OUT, `${name}@2x`);
		const even = 'scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=30,format=yuv420p';
		this.encode([
			...this.input(),
			...['-vf', even, '-c:v', 'libx264', '-preset', 'slow', '-crf', '20'],
			...['-movflags', '+faststart', '-an', `${out}.mp4`],
		]);
		this.encode([
			...this.input(),
			...['-vf', even, '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '30', '-row-mt', '1'],
			...['-an', `${out}.webm`],
		]);
		copyFileSync(this.last(), `${out}.png`);
		this.clean();
	}
}
