const REPO = 'Nightbr/factorai';
export const RELEASES = `https://github.com/${REPO}/releases`;

export type Platform = 'mac' | 'linux' | 'windows';

interface Release {
	tag_name: string;
	published_at: string;
	prerelease: boolean;
	draft: boolean;
	assets: { name: string; browser_download_url: string; size: number }[];
}

function download(release: Release, match: (name: string) => boolean) {
	const asset = release.assets.find((a) => match(a.name));
	if (!asset) return;
	return {
		tag: release.tag_name,
		date: release.published_at,
		alpha: release.prerelease,
		name: asset.name,
		url: asset.browser_download_url,
		size: asset.size,
	};
}

function windows(release: Release) {
	// The old factorai-setup-<version>.exe installs the Linux app under WSLg (ADR-0098).
	const installer = `factorai_${release.tag_name.slice(1)}_x64-setup.exe`;
	return download(release, (name) => name === installer);
}

export async function loadDownloads(request = fetch) {
	async function get(path: string) {
		const res = await request(`https://api.github.com/repos/${REPO}/releases${path}`, {
			headers: { Accept: 'application/vnd.github+json' },
		});
		if (!res.ok) throw new Error(String(res.status));
		return res.json();
	}

	const stable: Release = await get('/latest');
	const downloads = {
		mac: download(stable, (name) => name.endsWith('.dmg')),
		linux: download(stable, (name) => name.endsWith('.AppImage')),
		windows: windows(stable),
	};
	if (downloads.windows) return downloads;

	// Latest excludes prereleases (ADR-0064). Only look for an Alpha until
	// the first native Stable ships. Keep the two Stable links on failure.
	try {
		const recent: Release[] = await get('?per_page=5');
		for (const release of recent) {
			if (
				release.draft ||
				!release.prerelease ||
				!/^v\d+\.\d+\.\d+-alpha\.\d+$/.test(release.tag_name)
			) {
				continue;
			}
			downloads.windows = windows(release);
			if (downloads.windows) break;
		}
	} catch {
		// The Windows link falls back to all releases.
	}
	return downloads;
}
