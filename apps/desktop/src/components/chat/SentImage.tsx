import { Button } from '@factorai/ui';
import { ImageDialog } from './ImageDialog';
import { useRecordedImage } from './OutputImage';

/** An image the human sent, as the agent received it (F3). The frame keeps one
 *  size in every state, so a page that follows the latest reply never moves
 *  when an image arrives. */
export function SentImage({
	sessionId,
	rowKey,
	index,
	name,
}: {
	sessionId: string;
	rowKey: string;
	index: number;
	name: string;
}) {
	const image = useRecordedImage(sessionId, rowKey, index);
	return (
		<ImageDialog url={image.data} name={name} description="Sent with this message">
			<Button
				variant="quiet"
				aria-label={`Preview ${name}`}
				title={name}
				disabled={!image.data}
				className="h-28 w-44 max-w-full shrink-0 overflow-hidden rounded-md border border-border bg-background p-0 text-xs font-normal disabled:opacity-100"
			>
				{image.data ? (
					<img className="size-full object-contain" src={image.data} alt="" />
				) : (
					<span className={image.isError ? 'text-destructive' : 'text-muted-foreground'}>
						{image.isError ? 'Cannot load image' : 'Loading image…'}
					</span>
				)}
			</Button>
		</ImageDialog>
	);
}
