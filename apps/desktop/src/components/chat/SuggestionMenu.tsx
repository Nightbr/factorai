import { Button, cn } from '@factorai/ui';
import { useLayoutEffect, useRef, type ReactNode } from 'react';

interface MenuProps {
	id: string;
	label: string;
	/** What is being looked through. Defaults to the label. */
	title?: string;
	hint?: string;
	className?: string;
	listClassName?: string;
	children: ReactNode;
}

/** The list above the composer, for files and for skills (F3). The field keeps
 *  the focus and points at the current option. */
export function SuggestionMenu({
	id,
	label,
	title,
	hint,
	className,
	listClassName,
	children,
}: MenuProps) {
	return (
		<div
			className={cn(
				'absolute bottom-full left-0 z-10 mb-2 w-full overflow-hidden rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md',
				className,
			)}
		>
			<div className="flex items-center justify-between gap-2 px-2 py-1 text-xs text-muted-foreground">
				<span className="truncate">{title ?? label}</span>
				{hint && <span className="shrink-0">{hint}</span>}
			</div>
			<div
				className={cn('max-h-44 overflow-y-auto', listClassName)}
				id={id}
				role="listbox"
				aria-label={label}
			>
				{children}
			</div>
		</div>
	);
}

interface OptionProps {
	id: string;
	selected: boolean;
	className?: string;
	onChoose: () => void;
	children: ReactNode;
}

export function SuggestionOption({ id, selected, className, onChoose, children }: OptionProps) {
	const row = useRef<HTMLButtonElement>(null);
	useLayoutEffect(() => {
		if (selected) row.current?.scrollIntoView({ block: 'nearest' });
	}, [selected]);
	return (
		<Button
			ref={row}
			id={id}
			variant="ghost"
			size="sm"
			role="option"
			aria-selected={selected}
			tabIndex={-1}
			className={cn(
				'flex w-full justify-start gap-2 rounded-sm px-2 font-normal',
				selected && 'bg-secondary',
				className,
			)}
			// The field must not blur: a blur closes the list before the click.
			onMouseDown={(e) => e.preventDefault()}
			onClick={onChoose}
		>
			{children}
		</Button>
	);
}

export function SuggestionNote({ children }: { children: ReactNode }) {
	return <p className="px-2 py-1.5 text-xs text-muted-foreground">{children}</p>;
}
