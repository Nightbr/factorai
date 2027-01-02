import { IconButton } from '@factorai/ui';
import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { toastFailure } from '@lib/errorToast';
import { copyText } from '@lib/tauri';

/**
 * A command about an agent, whole and with Copy (F30): what installs it, what
 * updates it, and after a failure what to run by hand.
 */
export function AgentCommand({ command, testId }: { command: string; testId?: string }) {
	const [copied, setCopied] = useState(false);

	async function copy() {
		// A clipboard write can be refused by the platform. Unsaid, the next paste
		// into a terminal is whatever was there before.
		try {
			await copyText(command);
			setCopied(true);
			window.setTimeout(() => setCopied(false), 1600);
		} catch (error) {
			toastFailure('Could not copy the command', error);
		}
	}

	return (
		<div className="flex min-w-0 flex-1 items-center gap-2 rounded-md bg-secondary px-3 py-2">
			<code
				className="min-w-0 flex-1 select-text break-all font-mono text-secondary-foreground text-xs"
				data-testid={testId}
			>
				{command}
			</code>
			<IconButton
				aria-label={copied ? 'Copied' : 'Copy the command'}
				title={copied ? 'Copied' : 'Copy the command'}
				onClick={() => void copy()}
			>
				{copied ? <Check className="text-primary" /> : <Copy />}
			</IconButton>
		</div>
	);
}
