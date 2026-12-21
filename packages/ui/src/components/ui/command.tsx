import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Command as CommandPrimitive } from 'cmdk';
import { Search } from 'lucide-react';

import { cn } from '../../lib/utils';
import { DialogOverlay, DialogPortal, isOnToast } from './dialog';

/**
 * A type-to-jump list: one field over grouped rows, with combobox / listbox
 * semantics, arrows to move, Enter to run (ADR-0081).
 *
 * **The list never filters itself.** cmdk's built-in filter is off: it would
 * score and render every row it is given. The caller ranks and caps what it
 * passes in, so a workspace of thousands of sessions draws a few dozen rows.
 *
 * Every type-to-jump surface — the `Mod+K` palette and the file, content and
 * symbol pickers to come — is one of these with its own rows, not a mode of
 * one shared panel.
 */
const Command = React.forwardRef<
	React.ElementRef<typeof CommandPrimitive>,
	React.ComponentPropsWithoutRef<typeof CommandPrimitive>
>(({ className, ...props }, ref) => (
	<CommandPrimitive
		ref={ref}
		shouldFilter={false}
		loop
		className={cn(
			'flex h-full w-full flex-col overflow-hidden bg-background text-foreground',
			className,
		)}
		{...props}
	/>
));
Command.displayName = CommandPrimitive.displayName;

interface CommandDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** Read by assistive tech as the dialog's name; not drawn. */
	title: string;
	/** Radix returns focus to what had it before opening. A caller that moved
	 *  focus on purpose — it opened a session — prevents that here. */
	onCloseAutoFocus?: (event: Event) => void;
	/** A `Command` and its rows. The caller renders the `Command`, so it can
	 *  hold the selection and the query in the same component as the rows.
	 *  It mounts only while the dialog is open. */
	children: React.ReactNode;
	className?: string;
}

/**
 * A centred dialog for a `Command`, above the optical centre of the window.
 *
 * Built from this package's own dialog pieces rather than `Command.Dialog`, so
 * the overlay and the floating shadow are the ones every other dialog here
 * has (DESIGN.md, Elevation).
 */
function CommandDialog({
	open,
	onOpenChange,
	title,
	onCloseAutoFocus,
	children,
	className,
}: CommandDialogProps) {
	return (
		<DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
			<DialogPortal>
				<DialogOverlay className="bg-black/40" />
				<DialogPrimitive.Content
					aria-describedby={undefined}
					onCloseAutoFocus={onCloseAutoFocus}
					onInteractOutside={(event) => {
						if (isOnToast(event.target)) event.preventDefault();
					}}
					className={cn(
						'fixed top-[18%] left-1/2 z-50 w-[min(36rem,calc(100vw-2rem))] -translate-x-1/2 overflow-hidden rounded-lg border border-border shadow-md',
						className,
					)}
				>
					<DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title>
					{children}
				</DialogPrimitive.Content>
			</DialogPortal>
		</DialogPrimitive.Root>
	);
}

const CommandInput = React.forwardRef<
	React.ElementRef<typeof CommandPrimitive.Input>,
	React.ComponentPropsWithoutRef<typeof CommandPrimitive.Input>
>(({ className, ...props }, ref) => (
	<div className="flex items-center gap-2 border-border border-b px-3">
		<Search className="size-4 shrink-0 text-muted-foreground" />
		<CommandPrimitive.Input
			ref={ref}
			className={cn(
				'h-11 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50',
				className,
			)}
			{...props}
		/>
	</div>
));
CommandInput.displayName = CommandPrimitive.Input.displayName;

const CommandList = React.forwardRef<
	React.ElementRef<typeof CommandPrimitive.List>,
	React.ComponentPropsWithoutRef<typeof CommandPrimitive.List>
>(({ className, ...props }, ref) => (
	<CommandPrimitive.List
		ref={ref}
		className={cn('max-h-[min(60vh,26rem)] overflow-y-auto overflow-x-hidden p-1', className)}
		{...props}
	/>
));
CommandList.displayName = CommandPrimitive.List.displayName;

const CommandEmpty = React.forwardRef<
	React.ElementRef<typeof CommandPrimitive.Empty>,
	React.ComponentPropsWithoutRef<typeof CommandPrimitive.Empty>
>(({ className, ...props }, ref) => (
	<CommandPrimitive.Empty
		ref={ref}
		className={cn('px-2 py-6 text-center text-muted-foreground text-sm', className)}
		{...props}
	/>
));
CommandEmpty.displayName = CommandPrimitive.Empty.displayName;

/** A group of rows under a section label in the voice of `PROJECTS`
 *  (DESIGN.md, Menus): 12px uppercase, muted. */
const CommandGroup = React.forwardRef<
	React.ElementRef<typeof CommandPrimitive.Group>,
	React.ComponentPropsWithoutRef<typeof CommandPrimitive.Group>
>(({ className, ...props }, ref) => (
	<CommandPrimitive.Group
		ref={ref}
		className={cn(
			'[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider',
			className,
		)}
		{...props}
	/>
));
CommandGroup.displayName = CommandPrimitive.Group.displayName;

/** One row: the menu row's metrics — 28px by its padding, 14px text, a
 *  `secondary` ground while selected (DESIGN.md, Menus). */
const CommandItem = React.forwardRef<
	React.ElementRef<typeof CommandPrimitive.Item>,
	React.ComponentPropsWithoutRef<typeof CommandPrimitive.Item>
>(({ className, ...props }, ref) => (
	<CommandPrimitive.Item
		ref={ref}
		className={cn(
			'relative flex select-none items-center gap-2 rounded-sm px-2 py-1 text-sm outline-none data-[disabled=true]:pointer-events-none data-[selected=true]:bg-secondary data-[disabled=true]:opacity-50',
			className,
		)}
		{...props}
	/>
));
CommandItem.displayName = CommandPrimitive.Item.displayName;

/** A chord or a hint at the end of a row, in the label voice. */
function CommandShortcut({ className, ...props }: React.HTMLAttributes<HTMLSpanElement>) {
	return <span className={cn('ml-auto text-muted-foreground text-xs', className)} {...props} />;
}

/**
 * The strip under the list that says which keys drive it. Every type-to-jump
 * surface carries one: the keys are the same everywhere, and a dialog that
 * opens from a chord is used by people who want to stay on the keyboard.
 */
function CommandFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
	return (
		<div
			className={cn(
				'flex items-center gap-4 border-border border-t px-3 py-1.5 text-muted-foreground text-xs',
				className,
			)}
			{...props}
		/>
	);
}

/** One hint in a `CommandFooter`: the key, then what it does. */
function CommandHint({ keys, children }: { keys: string; children: React.ReactNode }) {
	return (
		<span className="flex items-center gap-1.5">
			<kbd className="rounded-sm border border-border px-1 font-sans text-xs">{keys}</kbd>
			{children}
		</span>
	);
}

export {
	Command,
	CommandFooter,
	CommandHint,
	CommandDialog,
	CommandInput,
	CommandList,
	CommandEmpty,
	CommandGroup,
	CommandItem,
	CommandShortcut,
};
