import { InlineEdit } from '@factorai/ui';
import { type ReactNode, useId, useState } from 'react';
import { reasonOf } from '@lib/errors';

interface NameFieldProps {
	icon: ReactNode;
	/** px before the icon, as for the row this stands in for. */
	indent: number;
	label: string;
	value: string;
	/** How much of the value is selected, from its start. All of it by default. */
	selectTo?: number;
	cancelOnBlur?: boolean;
	/** Answers whether the name was taken up, and rejects with why it was not. */
	submit: (name: string) => Promise<boolean>;
	onClose: () => void;
	'data-testid': string;
}

/** Under the last row on screen there is no room, and a reason out of sight is an
 *  Enter that does nothing. */
function showWhole(reason: HTMLElement | null): void {
	reason?.scrollIntoView({ block: 'nearest' });
}

/**
 * A row of the file tree with a field for a name (F12): one being renamed, or one
 * that is not there yet. A refused name says why under it.
 */
export function NameField({
	icon,
	indent,
	label,
	value,
	selectTo,
	cancelOnBlur,
	submit,
	onClose,
	'data-testid': testId,
}: NameFieldProps) {
	const [refusal, setRefusal] = useState<string | null>(null);
	const refusalId = useId();

	async function send(name: string): Promise<boolean> {
		try {
			const taken = await submit(name);
			setRefusal(null);
			return taken;
		} catch (err) {
			setRefusal(reasonOf(err));
			return false;
		}
	}

	return (
		<>
			<div
				style={{ paddingLeft: indent }}
				className="flex w-full items-center gap-1.5 bg-secondary py-[3px] pr-2 text-sm"
			>
				{icon}
				<InlineEdit
					value={value}
					selectTo={selectTo}
					cancelOnBlur={cancelOnBlur}
					aria-label={label}
					aria-describedby={refusalId}
					invalid={refusal !== null}
					data-testid={testId}
					onSubmit={send}
					onCancel={onClose}
				/>
			</div>
			{refusal !== null && (
				<p
					ref={showWhole}
					id={refusalId}
					role="alert"
					style={{ paddingLeft: indent + 20 }}
					className="py-[3px] pr-2 text-destructive text-xs"
				>
					{refusal}
				</p>
			)}
		</>
	);
}
