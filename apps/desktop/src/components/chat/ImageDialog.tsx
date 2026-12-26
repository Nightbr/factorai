import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from '@factorai/ui';
import type { ReactNode } from 'react';

/** The larger preview of an image in Chat, opened by its thumbnail (F3). */
export function ImageDialog({
	url,
	name,
	description,
	title,
	children,
}: {
	url: string | undefined;
	name: string;
	description: string;
	title?: string;
	/** The control that opens it. */
	children: ReactNode;
}) {
	return (
		<Dialog>
			<DialogTrigger asChild>{children}</DialogTrigger>
			<DialogContent className="max-w-[min(90vw,64rem)]">
				<DialogHeader className="min-w-0 pr-5">
					<DialogTitle className="truncate">{name}</DialogTitle>
					<DialogDescription className="truncate" title={title}>
						{description}
					</DialogDescription>
				</DialogHeader>
				{url && (
					<img className="mx-auto max-h-[70vh] max-w-full object-contain" src={url} alt={name} />
				)}
			</DialogContent>
		</Dialog>
	);
}
