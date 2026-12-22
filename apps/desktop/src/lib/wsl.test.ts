import { describe, expect, it } from 'vitest';
import { hostFolder, wslFolder } from './wsl';

describe('File Explorer WSL folders', () => {
	it('recognizes UNC aliases without changing case or spaces in the project path', () => {
		for (const server of ['\\\\wsl.localhost', '\\\\WSL$', '\\\\?\\UNC\\wsl.localhost']) {
			expect(hostFolder(`${server}\\Debian\\home\\Sam\\Demo app`, true)).toEqual({
				distro: 'Debian',
				path: '/home/Sam/Demo app',
			});
		}
		expect(wslFolder('\\\\wsl$\\Ubuntu')).toEqual({ distro: 'Ubuntu', path: '/' });
	});
	it('never treats a local drive or an unrelated share as a distribution', () => {
		expect(hostFolder('C:\\repo', true)).toBe('C:\\repo');
		expect(wslFolder('\\\\wsl.localhost.other\\Ubuntu\\repo')).toBeNull();
	});
	it('refuses to assign a distribution profile directory to Windows', () => {
		expect(() => hostFolder('\\\\wsl$\\Debian\\home\\Sam', false)).toThrow('Debian');
	});
});
