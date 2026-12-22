import {
	Button,
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from '@factorai/ui';
import { useQuery } from '@tanstack/react-query';
import { Image as ImageIcon } from 'lucide-react';
import { useState } from 'react';
import { type ChatAttachment } from '@lib/chatImages';
import { formatBytes } from '@lib/format';
import { basename } from '@lib/paths';
import { cmd } from '@lib/tauri';

export function AttachedImage({ item }: { item: ChatAttachment }) {
	const { path, externalImage } = item;
	const name = basename(path);
	const [broken, setBroken] = useState(false);
	const { data, isError } = useQuery({
		queryKey: ['chatImage', path],
		queryFn: () => cmd.readImage(path, 8 * 1024 * 1024),
		gcTime: 0,
		retry: false,
	});
	const url = data && !broken ? `data:${data.mime};base64,${data.base64}` : undefined;
	const description = externalImage ? 'Outside project' : 'Image';
	const detail =
		isError || broken ? 'Preview unavailable' : data ? formatBytes(data.size) : 'Loading…';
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
							onError={() => setBroken(true)}
						/>
					) : (
						<ImageIcon className="size-4 shrink-0" />
					)}
					<span className="min-w-0">
						<span className="block truncate font-medium">{name}</span>
						<span className="block truncate text-muted-foreground">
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
