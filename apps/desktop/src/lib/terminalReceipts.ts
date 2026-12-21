import type { TerminalId, TerminalOutputAck } from '@factorai/types';

/** One renderer-wide batch. Keep only the newest consumed offset per PTY
 * until Rust confirms receipt, including when a command never settles. */
export function terminalReceipts(send: (batch: TerminalOutputAck[]) => Promise<void>) {
	const pending = new Map<TerminalId, TerminalOutputAck>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let attempt = 0;

	function schedule(ms: number) {
		if (!timer && pending.size) timer = setTimeout(flush, ms);
	}

	function flush() {
		timer = undefined;
		if (!pending.size) return;
		const batch = Array.from(pending.values());
		const current = ++attempt;
		// If the reply is lost, resend the current high water marks. An older
		// reply must never clear a newer batch (ADR-0086).
		timer = setTimeout(flush, 1000);
		void send(batch).then(
			() => {
				if (current !== attempt) return;
				clearTimeout(timer);
				timer = undefined;
				for (const ack of batch) {
					if (pending.get(ack.id) === ack) pending.delete(ack.id);
				}
				schedule(8);
			},
			() => {
				// Leave the retry timer armed.
			},
		);
	}

	return {
		consumed(ack: TerminalOutputAck) {
			const prior = pending.get(ack.id);
			if (prior && prior.epoch === ack.epoch && prior.through >= ack.through) return;
			pending.set(ack.id, ack);
			schedule(8);
		},
		forget(id: TerminalId) {
			pending.delete(id);
		},
	};
}
