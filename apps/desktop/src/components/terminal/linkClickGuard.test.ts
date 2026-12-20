import { describe, expect, it, vi } from 'vitest';
import {
	createLinkHover,
	guardLinkClicks,
	holdsClickFromProgram,
} from '@components/terminal/linkClickGuard';

const CTRL = { ctrlKey: true, metaKey: false };
const CMD = { ctrlKey: false, metaKey: true };
const PLAIN = { ctrlKey: false, metaKey: false };

describe('holdsClickFromProgram', () => {
	it('holds back a ctrl- or cmd-click on a link while the program reads clicks', () => {
		// Claude Code turns on mouse reporting; without this it opened the link too.
		expect(holdsClickFromProgram(CTRL, true, 'any')).toBe(true);
		expect(holdsClickFromProgram(CMD, true, 'vt200')).toBe(true);
	});

	it('leaves a plain click on a link to the program', () => {
		expect(holdsClickFromProgram(PLAIN, true, 'any')).toBe(false);
	});

	it('leaves a ctrl-click off any link to the program', () => {
		expect(holdsClickFromProgram(CTRL, false, 'any')).toBe(false);
	});

	it('does nothing when the program does not read clicks', () => {
		// Nothing would be reported anyway, and the selection needs the event.
		expect(holdsClickFromProgram(CTRL, true, 'none')).toBe(false);
	});
});

describe('createLinkHover', () => {
	it('follows hover and leave', () => {
		const hover = createLinkHover();
		expect(hover.over).toBe(false);
		hover.hover();
		expect(hover.over).toBe(true);
		hover.leave();
		expect(hover.over).toBe(false);
	});
});

function mousedown(mods: { ctrlKey: boolean; metaKey: boolean }): Event {
	const event = new Event('mousedown', { bubbles: true, cancelable: true });
	return Object.assign(event, mods);
}

describe('guardLinkClicks', () => {
	function setup(mode = 'any') {
		const screen = new EventTarget();
		const hover = createLinkHover();
		const focus = vi.fn();
		const dispose = guardLinkClicks(screen, hover, () => mode, focus);
		return { screen, hover, focus, dispose };
	}

	it('stops a ctrl-click on a link before it reaches the mouse report', () => {
		const { screen, hover, focus } = setup();
		hover.hover();
		const event = mousedown(CTRL);
		const stop = vi.spyOn(event, 'stopPropagation');

		screen.dispatchEvent(event);

		expect(stop).toHaveBeenCalled();
		expect(event.defaultPrevented).toBe(true);
		expect(focus).toHaveBeenCalled();
	});

	it('lets every other press through untouched', () => {
		const { screen, hover, focus } = setup();
		const offLink = mousedown(CTRL);
		const offStop = vi.spyOn(offLink, 'stopPropagation');
		screen.dispatchEvent(offLink);

		hover.hover();
		const plain = mousedown(PLAIN);
		const plainStop = vi.spyOn(plain, 'stopPropagation');
		screen.dispatchEvent(plain);

		expect(offStop).not.toHaveBeenCalled();
		expect(plainStop).not.toHaveBeenCalled();
		expect(offLink.defaultPrevented || plain.defaultPrevented).toBe(false);
		expect(focus).not.toHaveBeenCalled();
	});

	it('removes its listener on teardown', () => {
		const { screen, hover, focus, dispose } = setup();
		hover.hover();
		dispose();

		screen.dispatchEvent(mousedown(CTRL));

		expect(focus).not.toHaveBeenCalled();
	});
});
