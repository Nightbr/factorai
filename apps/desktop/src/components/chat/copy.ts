import { toast } from '@factorai/ui';
import { toastFailure } from '@lib/errorToast';
import { copyText } from '@lib/tauri';

export function copy(text: string) {
	void copyText(text)
		.then(() => toast('Copied', { id: 'chat-copy' }))
		.catch((error: unknown) => toastFailure('Could not copy', error));
}
