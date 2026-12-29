import { Button, cn } from '@factorai/ui';
import { ImageDialog } from './ImageDialog';
import { useRecordedImage } from './OutputImage';

/** An image of a message: one the human sent, as the agent received it, or one
 *  a reply names (F3). The frame keeps one size in every state, so a page that
 *  follows the latest reply never moves when an image arrives. */
export function ImageFrame({
	sessionId,
	rowKey,
	index,
	name,
	description,
	large,
}: {
	sessionId: string;
	rowKey: string;
	index: number;
	name: string;
	description: string;
	/** What an agent shows is there to be read, not only recognised. */
	large?: boolean;
}) {
	const image = useRecordedImage(sessionId, rowKey, index);
	return (
		<ImageDialog url={image.data} name={name} description={description} title={description}>
			<Button
				variant="quiet"
				aria-label={`Preview ${name}`}
				title={name}
				disabled={!image.data}
				className={cn(
					'max-w-full shrink-0 overflow-hidden rounded-md border border-border bg-background p-0 text-xs font-normal disabled:opacity-100',
					large ? 'h-56 w-88' : 'h-28 w-44',
				)}
			>
				{image.data ? (
					<img
						className={cn('size-full', large ? 'object-scale-down' : 'object-contain')}
						src={image.data}
						alt=""
					/>
				) : (
					<span className={image.isError ? 'text-destructive' : 'text-muted-foreground'}>
						{image.isError ? 'Cannot load image' : 'Loading image…'}
					</span>
				)}
			</Button>
		</ImageDialog>
	);
}
