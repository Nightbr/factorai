const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loadDownloads } = require('./downloads.ts');

function release(version, ...files) {
	return {
		tag_name: `v${version}`,
		draft: false,
		prerelease: version.includes('-'),
		published_at: '2026-12-22T10:12:21Z',
		assets: files.map((name) => ({
			name,
			browser_download_url: `https://github.com/Nightbr/factorai/releases/download/v${version}/${name}`,
			size: 13593708,
		})),
	};
}

const legacy = release('0.57.0', 'factorai-setup-0.57.0.exe', 'factorai.dmg', 'factorai.AppImage');
const name = 'factorai_0.58.0-alpha.39_x64-setup.exe';
const alpha = release('0.58.0-alpha.39', name, `${name}.sig`);

test('only Windows moves to a native Alpha while Latest offers the WSLg installer', async () => {
	const recent = [
		{ ...alpha, draft: true, published_at: null },
		{ ...alpha, tag_name: 'alpha-channel' },
		release('0.58.0-alpha.40', name),
		alpha,
	];
	const result = await loadDownloads(async (url) =>
		Response.json(url.endsWith('/latest') ? legacy : recent),
	);
	assert.equal(result.mac.name, 'factorai.dmg');
	assert.equal(result.linux.tag, 'v0.57.0');
	assert.equal(result.windows.tag, alpha.tag_name);
	assert.equal(result.windows.url, alpha.assets[0].browser_download_url);
	assert.equal(result.windows.alpha, true);
});

test('native Stable takes precedence and needs just the Latest request', async () => {
	const setup = 'factorai_0.58.0_x64-setup.exe';
	let requests = 0;
	const result = await loadDownloads(async () => {
		requests++;
		return Response.json(release('0.58.0', 'factorai-setup-0.57.0.exe', setup));
	});
	assert.equal(requests, 1);
	assert.equal(result.windows.name, setup);
	assert.equal(result.windows.alpha, false);
});

test('missing or unavailable Alphas leave Stable downloads intact and never offer WSLg', async () => {
	for (const res of [Response.json([legacy]), new Response(null, { status: 403 })]) {
		const result = await loadDownloads(async (url) =>
			url.endsWith('/latest') ? Response.json(legacy) : res,
		);
		assert.equal(result.windows, undefined);
		assert.equal(result.mac.tag, legacy.tag_name);
	}
});
