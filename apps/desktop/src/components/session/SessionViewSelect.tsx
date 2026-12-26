import { Select, SelectContent, SelectItem, SelectTrigger } from '@factorai/ui';
import { MessageSquare, SquareTerminal } from 'lucide-react';
import { useRef } from 'react';

const VIEWS = [
	{ value: 'terminal', label: 'Terminal', Icon: SquareTerminal },
	{ value: 'chat', label: 'Chat', Icon: MessageSquare },
] as const;

/** Which view of the session is on screen (F3). One control instead of a chip
 *  per view, so the header's width goes to the branch and the title. */
export function SessionViewSelect({
	chat,
	onChange,
}: {
	chat: boolean;
	onChange: (chat: boolean) => void;
}) {
	const switched = useRef(false);
	const { label, Icon } = VIEWS[chat ? 1 : 0];
	return (
		<Select
			value={chat ? 'chat' : 'terminal'}
			onValueChange={(value) => {
				switched.current = true;
				onChange(value === 'chat');
			}}
		>
			<SelectTrigger
				aria-label="Session view"
				title="Session view"
				className="h-6 w-auto shrink-0 gap-1.5 border-border bg-transparent px-2 py-0 text-xs hover:bg-secondary [&>svg]:size-3.5 [&>svg]:shrink-0"
			>
				<Icon aria-hidden />
				<span className="@max-[32rem]:sr-only">{label}</span>
			</SelectTrigger>
			<SelectContent
				align="end"
				// The view just opened takes the focus. Radix would hand it back here.
				onCloseAutoFocus={(e) => {
					if (switched.current) e.preventDefault();
					switched.current = false;
				}}
			>
				{VIEWS.map(({ value, label, Icon }) => (
					<SelectItem key={value} value={value}>
						<span className="flex items-center gap-2">
							<Icon className="size-3.5" aria-hidden />
							{label}
						</span>
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}
