/** Only loaded by the native P9 runner. See terminal_bench.rs for the wire layout. */
import type { TerminalOutputAck } from '@factorai/types';
import { Channel, invoke } from '@tauri-apps/api/core';

const ascii = new TextDecoder();
export function parseFrame(body: ArrayBuffer) {
	if (!(body instanceof ArrayBuffer) || body.byteLength <= 80 || body.byteLength > 80 + 32768)
		throw new Error('Expected a raw PTY frame');
	const through = Number(new DataView(body).getBigUint64(72, true));
	if (!Number.isSafeInteger(through)) throw new Error('Invalid PTY offset');
	return {
		id: ascii.decode(new Uint8Array(body, 0, 36)),
		epoch: ascii.decode(new Uint8Array(body, 36, 36)),
		through,
		bytes: new Uint8Array(body, 80),
	};
}

export const received = { small: 0, large: 0 };

export async function subscribe(
	receive: (data: TerminalOutputAck & { bytes: Uint8Array }) => void,
) {
	const channel = new Channel<ArrayBuffer>((body) => {
		const frame = parseFrame(body);
		if (body.byteLength < 1024) received.small++;
		else received.large++;
		receive(frame);
	});
	const raw = await invoke<boolean>('bench_subscribe', { channel });
	if (!raw) return null;
	return () => {
		channel.onmessage = () => {};
	};
}
