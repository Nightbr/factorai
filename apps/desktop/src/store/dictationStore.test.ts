import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cmd } from '@lib/tauri';
import { useDictationStore } from './dictationStore';
import { usePrefsStore } from './prefsStore';

const state = () => useDictationStore.getState();
const place = vi.fn();

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

beforeEach(() => {
	vi.restoreAllMocks();
	place.mockReset();
	useDictationStore.setState({ active: null, level: 0, notice: null });
	vi.spyOn(cmd, 'dictationStart').mockResolvedValue();
	vi.spyOn(cmd, 'dictationStop').mockResolvedValue(' Run the tests. ');
	vi.spyOn(cmd, 'dictationCancel').mockResolvedValue();
});

describe('dictation', () => {
	it('places what was said where it started', async () => {
		await state().start('one', place);
		expect(state().active?.phase).toBe('listening');
		await state().finish();
		expect(place).toHaveBeenCalledExactlyOnceWith('one', 'Run the tests.');
		expect(state()).toMatchObject({ active: null, notice: null });
	});

	it('listens the way the preferences say', async () => {
		usePrefsStore.setState({
			dictationModel: 'whisper',
			dictationLanguage: 'ja',
			dictationMicrophone: { id: 'desk', name: 'Desk' },
		});
		await state().start('one', place);
		const options = { model: 'whisper', language: 'ja', microphone: 'desk' };
		expect(cmd.dictationStart).toHaveBeenCalledWith(expect.any(String), options);
	});

	it('follows a session that takes its agent id', async () => {
		await state().start('new', place);
		state().rebind('new', 'thread');
		await state().finish();
		expect(place).toHaveBeenCalledWith('thread', 'Run the tests.');
	});

	it('says so when nothing was said', async () => {
		vi.mocked(cmd.dictationStop).mockResolvedValue('  ');
		await state().start('one', place);
		await state().finish();
		expect(place).not.toHaveBeenCalled();
		expect(state().notice).toEqual({ sessionId: 'one', message: 'No speech was heard.' });
	});

	it('runs one at a time', async () => {
		await state().start('one', place);
		await state().start('two', place);
		expect(cmd.dictationStart).toHaveBeenCalledTimes(1);
		expect(state().active?.sessionId).toBe('one');
	});

	it('closes a microphone that opened after it was cancelled', async () => {
		const opening = deferred<void>();
		vi.mocked(cmd.dictationStart).mockReturnValue(opening.promise);
		const started = state().start('one', place);
		const id = state().active?.id;
		state().cancel();
		vi.mocked(cmd.dictationCancel).mockClear();
		opening.resolve();
		await started;
		expect(cmd.dictationCancel).toHaveBeenCalledExactlyOnceWith(id);
		expect(state().active).toBeNull();
	});

	it('waits for the microphone when it is finished while opening', async () => {
		const opening = deferred<void>();
		vi.mocked(cmd.dictationStart).mockReturnValue(opening.promise);
		void state().start('one', place);
		const finished = state().finish();
		expect(cmd.dictationStop).not.toHaveBeenCalled();
		opening.resolve();
		await finished;
		expect(place).toHaveBeenCalledWith('one', 'Run the tests.');
	});

	it('forgets what was said when cancelled while transcribing', async () => {
		const answer = deferred<string>();
		vi.mocked(cmd.dictationStop).mockReturnValue(answer.promise);
		await state().start('one', place);
		const finished = state().finish();
		await Promise.resolve();
		state().cancel();
		answer.resolve('Too late.');
		await finished;
		expect(place).not.toHaveBeenCalled();
		expect(state().notice).toBeNull();
	});

	it('explains a microphone that would not open', async () => {
		vi.mocked(cmd.dictationStart).mockRejectedValue({
			kind: 'Process',
			message: 'No microphone was found.',
		});
		await state().start('one', place);
		expect(state().active).toBeNull();
		expect(state().notice?.message).toBe('No microphone was found.');
	});
});
