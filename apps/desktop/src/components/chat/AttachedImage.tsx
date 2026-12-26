import {
	Button,
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from '@factorai/ui';
import { useQueries } from '@tanstack/react-query';
import { Image as ImageIcon } from 'lucide-react';
import { type ChatAttachment, isChatImage } from '@lib/chatImages';
import { formatBytes } from '@lib/format';
import { basename } from '@lib/paths';
import { cmd } from '@lib/tauri';

type Preview = { url: string; size: number } | 'loading' | 'invalid';

export function useImagePreviews(attachments: ChatAttachment[]) {
	const paths = attachments.filter(isChatImage).map((item) => item.path);
	const queries = useQueries({
		queries: paths.map((path) => ({
			queryKey: ['chatImage', path],
			queryFn: async () => {
				const data = await cmd.readImage(path, 8 * 1024 * 1024);
				const image = new Image();
				image.src = `data:${data.mime};base64,${data.base64}`;
				await image.decode();
				return { url: image.src, size: data.size };
			},
			gcTime: 0,
			staleTime: Infinity,
			retry: false,
		})),
	});
	return new Map<string, Preview>(
		paths.map((path, i) => {
			const query = queries[i];
			return [path, query.data ?? (query.isError ? 'invalid' : 'loading')];
		}),
	);
}

export function AttachedImage({ item, preview }: { item: ChatAttachment; preview: Preview }) {
	const { path, externalImage } = item;
	const name = basename(path);
	const url = typeof preview === 'object' ? preview.url : undefined;
	const description = externalImage ? 'Outside project' : 'Image';
	const detail =
		preview === 'invalid'
			? 'Cannot load image'
			: preview === 'loading'
				? 'Loading…'
				: formatBytes(preview.size);
	return (
		<Dialog>
			<DialogTrigger asChild>
				<Button
					aria-label={`Preview ${name}`}
					title={path}
					variant="quiet"
					size="sm"
					disabled={!url}
					className="h-12 min-w-0 max-w-64 justify-start gap-2 px-0.5 text-left text-xs font-normal text-secondary-foreground disabled:opacity-100"
				>
					{url ? (
						<img
							className="h-10 w-14 shrink-0 rounded-sm bg-background object-contain"
							src={url}
							alt=""
						/>
					) : (
						<ImageIcon className="size-4 shrink-0" />
					)}
					<span className="min-w-0">
						<span className="block truncate font-medium">{name}</span>
						<span
							className={
								preview === 'invalid'
									? 'block truncate text-destructive'
									: 'block truncate text-muted-foreground'
							}
						>
							{description} · {detail}
						</span>
					</span>
				</Button>
			</DialogTrigger>
			<DialogContent className="max-w-[min(90vw,64rem)]">
				<DialogHeader className="min-w-0 pr-5">
					<DialogTitle className="truncate">{name}</DialogTitle>
					<DialogDescription className="truncate" title={path}>
						{description} · {detail} · {path}
					</DialogDescription>
				</DialogHeader>
				{url && (
					<img className="mx-auto max-h-[70vh] max-w-full object-contain" src={url} alt={name} />
				)}
			</DialogContent>
		</Dialog>
	);
}
