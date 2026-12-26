import { Button } from '@factorai/ui';
import { useQuery } from '@tanstack/react-query';
import { cmd } from '@lib/tauri';
import { ImageDialog } from './ImageDialog';

/** An image a tool returned, as the agent saw it. It comes from the transcript,
 *  because the file it was read from can change or go away (F3). */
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
	const image = useQuery({
		queryKey: ['chatOutputImage', sessionId, rowKey, index],
		queryFn: async () => {
			const decoded = new Image();
			decoded.src = await cmd.readChatImage(sessionId, rowKey, index);
			await decoded.decode();
			return decoded.src;
		},
		// A record never changes once written. Megabytes go when the row closes.
		staleTime: Infinity,
		gcTime: 0,
		retry: false,
	});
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
