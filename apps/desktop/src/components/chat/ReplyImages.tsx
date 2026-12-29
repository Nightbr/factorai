import type { ChatReplyImage } from '@factorai/types';
import { createContext, useContext } from 'react';
import { basename } from '@lib/paths';
import { ImageFrame } from './ImageFrame';

/** The reply being drawn. A context, so the Markdown's component map stays one
 *  object and a frame is not mounted again each time its reply renders. */
export const Reply = createContext<{
	sessionId: string;
	rowKey: string;
	images: ChatReplyImage[];
} | null>(null);

/** The images one block of a reply names, under it (F3, ADR-0125). */
export function ReplyImages({ places }: { places: unknown }) {
	const reply = useContext(Reply);
	if (!reply || !Array.isArray(places)) return null;
	return (
		<div className="not-prose my-2 flex flex-wrap gap-2">
			{places.map((place: number) => {
				const { index, path } = reply.images[place];
				return (
					<ImageFrame
						key={index}
						sessionId={reply.sessionId}
						rowKey={reply.rowKey}
						index={index}
						name={basename(path)}
						description={path}
						large
					/>
				);
			})}
		</div>
	);
}
