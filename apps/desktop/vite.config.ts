import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import Icons from 'unplugin-icons/vite';
import { defineConfig } from 'vite';
import pkg from './package.json' with { type: 'json' };
import { pdfjsAssets } from './vite/pdfjsAssets';
import { xtermPatch } from './vite/xterm';

// Stamped into the bundle so the crash screen can name the build it came from
// (components/layout/ErrorBoundary.tsx). A build-time constant rather than a
// `getVersion()` call because the crash path must not depend on the Tauri
// bridge still working. Declared in src/vite-env.d.ts.
//
// **The repo holds the next stable version** (ADR-0064), and the release
// workflow rewrites it to the exact version it is building — `0.49.0-alpha.3`,
// or `0.49.0` on promote — before `beforeBuildCommand` runs, setting
// `FACTORAI_RELEASE` as it does. Anything built without that is not a release
// and says so: `0.49.0-dev` names the stable it is heading for without
// claiming to be it.
const APP_VERSION = process.env.FACTORAI_RELEASE ? pkg.version : `${pkg.version}-dev`;

const xterm = xtermPatch();

export default defineConfig({
	define: {
		__APP_VERSION__: JSON.stringify(APP_VERSION),
	},
	// `Icons` compiles the `~icons/<collection>/<name>` imports in
	// lib/fileIcon.ts into React components at build time (ADR-0006). Only the
	// icons we import statically end up in the bundle — nothing is fetched at
	// runtime, which a Tauri app with no network access requires.
	// `pdfjsAssets` stages pdf.js's fonts, CMaps and WASM decoders into
	// `public/pdfjs/` — see that file for why they can't be left in
	// node_modules (ADR-0018).
	plugins: [xterm, tailwindcss(), react(), Icons({ compiler: 'jsx', jsx: 'react' }), pdfjsAssets()],
	clearScreen: false,
	optimizeDeps: {
		rolldownOptions: { plugins: [xterm] },
		// Monaco arrives through a lazy chunk, so Vite would only discover it the
		// first time a file is opened — then prebundle and reload the page
		// mid-interaction. Listing it here gets that work done at server start.
		include: [
			'monaco-editor/editor/editor.api',
			'monaco-editor/basic-languages/monaco.contribution',
			// JSON's tokenizer, which the basic set leaves out — see the note in
			// components/viewer/monaco.ts. Same prebundle reasoning as the two
			// above: discovered lazily, it would reload the page the first time
			// someone opened a .json file.
			'monaco-editor/languages/features/json/tokenization',
			// The find widget's contribution, which `editor.api` does not
			// register on its own, and the icon font its buttons draw from —
			// same file, same prebundle reasoning.
			'monaco-editor/features/find/register',
			'monaco-editor/features/codicon/register',
			// pdf.js arrives through a lazier chunk still — only when a PDF is
			// opened — so it would otherwise prebundle and reload the page at
			// exactly that moment. Same reasoning as Monaco's three above.
			'pdfjs-dist',
			// Mermaid is lazier still — only a markdown file with a diagram in it
			// pulls it — and it fans out into dozens of CJS grammar packages, so
			// discovering it at that moment is a long prebundle *and* a page
			// reload mid-read. Same reasoning as the three above.
			'mermaid',
		],
	},
	server: {
		port: 1420,
		strictPort: true,
		watch: {
			ignored: ['**/src-tauri/**'],
		},
	},
	resolve: {
		alias: {
			'@': resolve(__dirname, './src'),
			'@components': resolve(__dirname, './src/components'),
			'@hooks': resolve(__dirname, './src/hooks'),
			'@lib': resolve(__dirname, './src/lib'),
			'@store': resolve(__dirname, './src/store'),
			'@routes': resolve(__dirname, './src/routes'),
		},
	},
});
