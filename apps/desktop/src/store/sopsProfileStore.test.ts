import { expect, it } from 'vitest';
import { useSopsProfileStore } from './sopsProfileStore';

it('keeps the profile chosen for a file that is renamed', () => {
	useSopsProfileStore.setState({ byPath: { '/p/env/prod.yaml': 'prod', '/p/a.yaml': 'dev' } });
	useSopsProfileStore.getState().movePaths('/p/env', '/p/secrets');
	expect(useSopsProfileStore.getState().byPath).toEqual({
		'/p/secrets/prod.yaml': 'prod',
		'/p/a.yaml': 'dev',
	});
});
