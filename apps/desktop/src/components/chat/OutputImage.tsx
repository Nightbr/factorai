import { Button } from '@factorai/ui';
import { useQuery } from '@tanstack/react-query';
import { cmd } from '@lib/tauri';
import { ImageDialog } from './ImageDialog';

/** An image as the agent saw it. It comes from the transcript, because the file
 *  it was read from can change or go away (F3). */
export function useRecordedImage(sessionId: string, rowKey: string, index: number) {
	return useQuery({
		queryKey: ['chatRecordedImage', sessionId, rowKey, index],
		queryFn: async () => {
			const decoded = new Image();
			decoded.src = await cmd.readChatImage(sessionId, rowKey, index);
			await decoded.decode();
			return decoded.src;
		},
		// A record never changes once written. Megabytes go when it leaves the page.
		staleTime: Infinity,
		gcTime: 0,
		retry: false,
	});
}

/** An image a tool returned, in its open row. */
export function OutputImage({
	sessionId,
	rowKey,
	index,
	name,
	description,
}: {
	sessionId: string;
	rowKey: string;
	index: number;
	name: string;
	description: string;
}) {
	const image = useRecordedImage(sessionId, rowKey, index);
	if (!image.data)
		return (
			<p className={image.isError ? 'text-destructive' : 'text-muted-foreground'}>
				{image.isError ? 'Cannot load image' : 'Loading image…'}
			</p>
		);
	return (
		<ImageDialog url={image.data} name={name} description={description}>
			<Button
				variant="quiet"
				aria-label={`Preview ${name}`}
				className="h-auto max-w-full justify-start p-0"
			>
				<img
					className="max-h-72 max-w-full rounded-sm border border-border bg-background object-contain"
					src={image.data}
					alt=""
				/>
			</Button>
		</ImageDialog>
	);
}
