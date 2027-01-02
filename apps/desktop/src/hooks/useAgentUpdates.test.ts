import type { AgentUpdateCheck } from '@factorai/types';
import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { queryKeys } from '@lib/queryKeys';
import { useAgentUpdatesStore } from '@store/agentUpdatesStore';

const checkUpdate = vi.hoisted(() => vi.fn());
vi.mock('@lib/tauri', () => ({ cmd: { checkAgentUpdate: checkUpdate } }));

const { checkAgentUpdate, checkAgentUpdates } = await import('./useAgentUpdates');

function check(version: string | null, latest: string | null = '2.3.0'): AgentUpdateCheck {
	return {
		status: { installed: version !== null, binaryPath: '/bin/claude', version },
		owner: 'native',
		command: 'claude update',
		state: latest ? 'available' : 'unchecked',
		latest,
		updater: latest ? 'ready' : null,
		restartsServer: false,
	};
}

describe('a check of one agent', () => {
	let client: QueryClient;
	const key = queryKeys.agentCli('claude');
	const stored = () => useAgentUpdatesStore.getState().checks.claude;

	beforeEach(() => {
		client = new QueryClient();
		useAgentUpdatesStore.setState({ checks: {}, checking: false });
		checkUpdate.mockReset();
	});

	it('gives every surface the version it read', async () => {
		checkUpdate.mockResolvedValue(check('2.1.0'));
		await checkAgentUpdate(client, 'claude');
		expect(stored()?.latest).toBe('2.3.0');
		expect(client.getQueryData(key)).toEqual(check('2.1.0').status);
	});

	it('does not take away an agent that is missing for a moment', async () => {
		const found = check('2.1.0');
		checkUpdate.mockResolvedValueOnce(found);
		await checkAgentUpdate(client, 'claude');
		checkUpdate.mockResolvedValueOnce(check(null, null));
		await checkAgentUpdate(client, 'claude');
		expect(stored()).toEqual(found);
		expect(client.getQueryData(key)).toEqual(found.status);
	});

	it('is dropped when a newer one was started', async () => {
		let answer: (check: AgentUpdateCheck) => void = () => {};
		checkUpdate.mockReturnValueOnce(new Promise<AgentUpdateCheck>((resolve) => (answer = resolve)));
		const older = checkAgentUpdate(client, 'claude');
		checkUpdate.mockResolvedValueOnce(check('2.2.0'));
		await checkAgentUpdate(client, 'claude');
		answer(check('2.1.0'));
		await older;
		expect(stored()?.status.version).toBe('2.2.0');
	});

	it('of all of them is said to be out until the last one ends, failed or not', async () => {
		checkUpdate.mockRejectedValueOnce(new Error('no')).mockResolvedValueOnce(check('0.1.0'));
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const all = checkAgentUpdates(client);
		expect(useAgentUpdatesStore.getState().checking).toBe(true);
		await all;
		expect(useAgentUpdatesStore.getState().checking).toBe(false);
	});
});
