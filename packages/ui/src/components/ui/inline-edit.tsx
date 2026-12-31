import * as React from 'react';

import { cn } from '../../lib/utils';

interface InlineEditBaseProps {
	/** The name as it stands. Also what Escape restores, and what a blur with an
	 *  empty field falls back to. */
	value: string;
	/** Called on Escape, and after a commit. The caller closes the editor here;
	 *  this component owns no open/closed state of its own. */
	onCancel: () => void;
	/** How much of the value is selected on mount, from its start. All of it by
	 *  default. A file's name is selected up to its extension. */
	selectTo?: number;
	/** For something that does not exist until it is named: leaving the field gives
	 *  up instead of committing, and Enter submits even an empty one. */
	cancelOnBlur?: boolean;
	/** The name was refused. Marks the field for a screen reader. */
	invalid?: boolean;
	/** The element that says why, while `invalid`. */
	'aria-describedby'?: string;
	placeholder?: string;
	'aria-label'?: string;
	className?: string;
	'data-testid'?: string;
}

/** One of the two, by whether the name can be turned down. */
type InlineEditProps = InlineEditBaseProps &
	(
		| {
				/** Called with the trimmed value on Enter or on blur, and only when it
				 *  actually changed — so committing an unmodified name costs no write. */
				onCommit: (value: string) => void;
				onSubmit?: never;
		  }
		| {
				onCommit?: never;
				/** For a name that can be refused, such as a file's. The field holds
				 *  still until the promise settles, and `false` leaves it open with the
				 *  text as typed. Saying why is the caller's, which has room for a
				 *  sentence. An empty name is submitted too: it is one more to refuse. */
				onSubmit: (value: string) => Promise<boolean>;
		  }
	);

/**
 * Rename something in place: a text field that looks like the label it replaces.
 *
 * **Not a dialog.** The one caller today is a sidebar group's name, and the group
 * is created by a *gesture* — dragging one project onto another. Interrupting
 * that with a modal, whose Cancel then has to decide whether the group survives,
 * is a worse answer than editing the row you just made. The group exists either
 * way, so an abandoned rename cannot lose the grouping.
 *
 * **The text is selected on mount**, because every use of this so far is "here is
 * a default, replace it" rather than "here is your text, amend it". Typing
 * replaces; a click places the caret if you would rather edit.
 *
 * **Three exits, and they mean different things.** Enter commits. Escape restores
 * the previous value. Blur commits too, unless `cancelOnBlur` — losing focus while renaming is almost
 * always "I am done", and treating it as a cancel silently discards typing the
 * user watched themselves do. That is the opposite of the file tree's rule for a
 * *destructive* confirm, and deliberately so: this one is reversible by renaming
 * again.
 *
 * **A refused name keeps its field** (`onSubmit`). The text stays to be fixed
 * rather than typed again, and the field takes focus back, so a blur that was
 * refused is not lost behind whatever was clicked.
 *
 * Built on the same `input` styling as `Input` but stripped of its border and
 * background: it stands in for a label inside a dense row, so chrome around it
 * would make the row jump by the border's width the moment editing began.
 */
const InlineEdit = React.forwardRef<HTMLInputElement, InlineEditProps>(
	(
		{
			value,
			onCommit,
			onSubmit,
			onCancel,
			selectTo,
			cancelOnBlur,
			invalid,
			placeholder,
			className,
			'aria-label': ariaLabel,
			'aria-describedby': describedBy,
			'data-testid': testId,
		},
		ref,
	) => {
		const [draft, setDraft] = React.useState(value);
		// Guards the blur handler against firing after Enter or Escape has already
		// resolved this edit — both of those blur the field on their way out, and
		// without the guard a commit would be followed by a second one.
		const settled = React.useRef(false);
		const input = React.useRef<HTMLInputElement | null>(null);
		const [submitting, setSubmitting] = React.useState(false);
		/** The text that was turned down last. Leaving the field with it still there
		 *  gives up, or there would be no way out but Escape. */
		const refused = React.useRef<string | null>(null);

		const canRefuse = onSubmit !== undefined;
		const pressed = React.useRef(false);
		/** How to leave, once the press that took the focus has ended. */
		const leaving = React.useRef<(() => void) | null>(null);
		// **A click outside lands before the field goes.** Focus leaves on the way
		// down, and what is under the pointer is decided on the way up: a list that
		// closes up in between gives the click to the row below, or the menu of one.
		React.useEffect(() => {
			if (!canRefuse) return;
			let timer: ReturnType<typeof setTimeout> | undefined;
			const down = () => {
				pressed.current = true;
			};
			const up = () => {
				pressed.current = false;
				// The click comes after this event, in the same task.
				timer = setTimeout(() => {
					leaving.current?.();
					leaving.current = null;
				});
			};
			window.addEventListener('pointerdown', down, true);
			window.addEventListener('pointerup', up, true);
			window.addEventListener('pointercancel', up, true);
			return () => {
				clearTimeout(timer);
				window.removeEventListener('pointerdown', down, true);
				window.removeEventListener('pointerup', up, true);
				window.removeEventListener('pointercancel', up, true);
			};
		}, [canRefuse]);

		const submit = React.useCallback(
			async (send: (value: string) => Promise<boolean>) => {
				settled.current = true;
				setSubmitting(true);
				const taken = await send(draft.trim());
				if (taken) {
					onCancel();
					return;
				}
				refused.current = draft;
				settled.current = false;
				setSubmitting(false);
				input.current?.focus();
			},
			[draft, onCancel],
		);

		const commit = React.useCallback(() => {
			if (settled.current) return;
			// An unchanged name is nothing to do, unless there is nothing yet: Enter on
			// the empty field of something new asks for it, and gets told why not.
			if (onSubmit && (cancelOnBlur || draft !== value)) {
				void submit(onSubmit);
				return;
			}
			settled.current = true;
			const next = draft.trim();
			// An empty field is not a name. Falling back to the previous value rather
			// than erroring keeps the exit paths simple: there is no state where the
			// editor refuses to close.
			if (next && next !== value) onCommit?.(next);
			onCancel();
		}, [cancelOnBlur, draft, onCancel, onCommit, onSubmit, submit, value]);

		const cancel = React.useCallback(() => {
			if (settled.current) return;
			settled.current = true;
			onCancel();
		}, [onCancel]);

		// **Focus and select on mount, then once more on the next frame.** Two
		// awkward details are behind this, both learnt the hard way:
		//
		// - It cannot live in the `ref` callback. An inline callback is a new
		//   function every render, so React detaches and reattaches it each time —
		//   re-running `select()` right before every keystroke, which replaces the
		//   whole draft with the character just typed. Typing "Pro" left "o".
		// - One focus on mount is not enough when a **menu** opened this editor. A
		//   Radix menu tears its focus scope down *after* the item's `onSelect` has
		//   mounted us, so it moves focus away again — to the trigger, or to the
		//   body when `onCloseAutoFocus` is prevented. Measured: `activeElement` was
		//   `BODY` and every keystroke went nowhere. The second pass runs after that
		//   teardown and is a no-op in every other case.
		const setRef = React.useCallback(
			(node: HTMLInputElement | null) => {
				input.current = node;
				if (typeof ref === 'function') ref(node);
				else if (ref) ref.current = node;
			},
			[ref],
		);
		const onMount = React.useRef(selectTo);
		React.useEffect(() => {
			const take = () => {
				input.current?.focus();
				input.current?.setSelectionRange(0, onMount.current ?? input.current.value.length);
			};
			take();
			const frame = requestAnimationFrame(() => {
				// Only if it was taken away: whoever is typing already would have what
				// they typed selected, and replaced by the next key.
				if (document.activeElement !== input.current) take();
			});
			return () => cancelAnimationFrame(frame);
		}, []);

		return (
			<input
				ref={setRef}
				value={draft}
				aria-label={ariaLabel}
				data-testid={testId}
				data-inline-edit=""
				aria-invalid={invalid || undefined}
				aria-describedby={invalid ? describedBy : undefined}
				readOnly={submitting}
				placeholder={placeholder}
				onChange={(e) => setDraft(e.target.value)}
				onBlur={() => {
					// Another window took the focus, and gives it back here. What is typed
					// may be half a name, and `onSubmit` acts on more than this app.
					if (onSubmit && !document.hasFocus()) return;
					const leave = cancelOnBlur || refused.current === draft ? cancel : commit;
					if (canRefuse && pressed.current) leaving.current = leave;
					else leave();
				}}
				onKeyDown={(e) => {
					if (e.key === 'Enter') {
						e.preventDefault();
						commit();
						return;
					}
					if (e.key === 'Escape') {
						e.preventDefault();
						cancel();
						return;
					}
					// **Every other key stops here.** The row this sits in is a drag
					// handle with `Alt`+arrow shortcuts, and its ancestors carry menu and
					// navigation keys — so without this, typing a name would also be
					// reordering the sidebar.
					e.stopPropagation();
				}}
				// A click in the field must not reach the row behind it, which would
				// expand the group or start a drag.
				onClick={(e) => e.stopPropagation()}
				onPointerDown={(e) => e.stopPropagation()}
				className={cn(
					'min-w-0 flex-1 bg-transparent text-foreground outline-none focus-visible:outline-none',
					className,
				)}
			/>
		);
	},
);
InlineEdit.displayName = 'InlineEdit';

export { InlineEdit };
