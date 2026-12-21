import { expect, it } from 'vitest';
import { parseFrame } from './terminalBenchTransport';

it('keeps the terminal, reload epoch and cumulative offset separate from raw bytes', () => {
	const id = crypto.randomUUID();
	const epoch = crypto.randomUUID();
	const through = 2 ** 32 + 3;
	const payload = Uint8Array.from({ length: 32768 }, (_, i) => i % 256);
	const body = new ArrayBuffer(80 + payload.length);
	new Uint8Array(body).set(new TextEncoder().encode(id + epoch));
	new DataView(body).setBigUint64(72, BigInt(through), true);
	new Uint8Array(body, 80).set(payload);
	const frame = parseFrame(body);
	expect(frame).toEqual({ id, epoch, through, bytes: payload });
	expect(frame.bytes.buffer).toBe(body);
});

it('rejects empty or oversized PTY frames and offsets that cannot be acknowledged', () => {
	for (const length of [0, 79, 80, 80 + 32769]) {
		expect(() => parseFrame(new ArrayBuffer(length))).toThrow('raw PTY frame');
	}
	const body = new ArrayBuffer(81);
	new DataView(body).setBigUint64(72, 2n ** 53n, true);
	expect(() => parseFrame(body)).toThrow('offset');
});
