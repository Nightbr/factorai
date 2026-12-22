import { useCallback, useEffect, useRef, useState } from 'react';
import { loadDownloads, type Platform, RELEASES } from './downloads';
import styles from './bento.module.css';

const PLATFORMS = {
	mac: { name: 'macOS', detail: 'Universal .dmg, Apple Silicon and Intel' },
	linux: { name: 'Linux', detail: '.AppImage, x86-64' },
	windows: { name: 'Windows', detail: 'Native x64 installer, WSL 2 optional' },
};

type Downloads = Awaited<ReturnType<typeof loadDownloads>>;

function detect(): Platform {
	if (typeof navigator === 'undefined') return 'mac';
	const ua = navigator.userAgent;
	if (/Windows/i.test(ua)) return 'windows';
	if (/Linux|X11/i.test(ua) && !/Android/i.test(ua)) return 'linux';
	return 'mac';
}

function setModalParam(on: boolean) {
	const url = new URL(window.location.href);
	if (on) url.searchParams.set('modal', 'download');
	else url.searchParams.delete('modal');
	if (url.href !== window.location.href) window.history.replaceState(null, '', url.href);
}

function mb(bytes: number): string {
	if (bytes < 1048576) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
	return `${(bytes / 1048576).toFixed(0)} MB`;
}

function ago(iso: string): string {
	const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
	if (days <= 0) return 'today';
	if (days === 1) return 'yesterday';
	if (days < 30) return `${days} days ago`;
	return new Date(iso).toLocaleDateString('en', {
		month: 'short',
		day: 'numeric',
		year: 'numeric',
	});
}

export function Download() {
	const [platform, setPlatform] = useState<Platform>('mac');
	const [downloads, setDownloads] = useState<Partial<Downloads>>({});
	const dialog = useRef<HTMLDialogElement>(null);

	useEffect(() => {
		setPlatform(detect());
		loadDownloads()
			.then(setDownloads)
			.catch(() => {
				// The links already point to GitHub if the API is unavailable.
			});
	}, []);

	// The dialog's state is `?modal=download`, distinct from `#download`, which
	// is the section. Opening it, from any button or from the navbar's and
	// footer's Download, writes the query (a link to the dialog is a link worth
	// sharing); closing it removes the query. Arriving with it opens it.
	const open = useCallback(() => {
		const d = dialog.current;
		if (!d || d.open) return;
		setModalParam(true);
		d.showModal();
	}, []);
	const close = useCallback(() => dialog.current?.close(), []);

	useEffect(() => {
		const d = dialog.current;
		if (!d) return;
		const onClick = (e: MouseEvent) => {
			const target = e.target as Element | null;
			if (!target?.closest('.open-download')) return;
			e.preventDefault();
			open();
		};
		const onClose = () => setModalParam(false);
		// A click on the backdrop is a click on the dialog element itself.
		const onBackdrop = (e: MouseEvent) => {
			if (e.target === d) d.close();
		};
		const onUrl = () => {
			if (new URLSearchParams(window.location.search).get('modal') === 'download') open();
		};
		// Capture phase: the navbar's Download is a router Link, and the router
		// must not navigate (and drop the section hash) before this runs.
		document.addEventListener('click', onClick, true);
		d.addEventListener('close', onClose);
		d.addEventListener('click', onBackdrop);
		window.addEventListener('popstate', onUrl);
		const t = window.setTimeout(onUrl, 400);
		return () => {
			window.clearTimeout(t);
			document.removeEventListener('click', onClick, true);
			d.removeEventListener('close', onClose);
			d.removeEventListener('click', onBackdrop);
			window.removeEventListener('popstate', onUrl);
		};
	}, [open]);

	const primary = downloads[platform];
	const href = (p: Platform) =>
		downloads[p]?.url ?? (p === 'windows' ? RELEASES : `${RELEASES}/latest`);
	const order: Platform[] = [
		platform,
		...(['mac', 'linux', 'windows'] as Platform[]).filter((p) => p !== platform),
	];

	return (
		<section className={styles.download} id="download">
			<span className={styles.eyebrow}>get it</span>
			<h2 className={styles.heading}>Forge your own.</h2>
			<div className={styles.ctaRow}>
				<a className={styles.cta} href={href(platform)}>
					Download for {PLATFORMS[platform].name}
					{primary?.alpha && ' (Alpha)'}
				</a>
				<button type="button" className={styles.ctaSecondary} onClick={open}>
					Other platforms
				</button>
			</div>
			<p className={styles.ctaDetail}>
				{PLATFORMS[platform].detail}
				{primary && ` · ${mb(primary.size)} · ${primary.tag}, ${ago(primary.date)}`}
				{' · '}needs <a href="https://claude.com/claude-code">Claude Code</a> or{' '}
				<a href="https://developers.openai.com/codex/cli">Codex</a>
			</p>
			<p className={styles.ctaDetail}>
				{primary?.alpha
					? 'For prerelease updates, select Alpha in Settings → Advanced → Update channel.'
					: 'Updates download automatically. You choose when to restart.'}{' '}
				<a href="/docs/installation#updates">Installation and updates</a>
			</p>

			<dialog ref={dialog} className={styles.dialog} aria-label="Choose a platform">
				<div className={styles.dialogHead}>
					<span className={styles.eyebrow}>Choose a platform</span>
					<button type="button" className={styles.close} onClick={close} aria-label="Close">
						×
					</button>
				</div>
				<ul className={styles.platforms}>
					{order.map((p, i) => {
						const asset = downloads[p];
						return (
							<li key={p} data-detected={i === 0 ? '' : undefined}>
								<a href={href(p)}>
									<span className={styles.platformName}>
										{PLATFORMS[p].name}
										{asset?.alpha && ' Alpha'}
										{i === 0 && <small>detected</small>}
									</span>
									<span className={styles.platformDetail}>{PLATFORMS[p].detail}</span>
									<span className={styles.platformAsset}>
										{asset
											? `${asset.name} · ${mb(asset.size)} · ${ago(asset.date)}`
											: p === 'windows'
												? 'Choose the file ending in _x64-setup.exe on GitHub'
												: 'View the latest stable release on GitHub'}
									</span>
								</a>
							</li>
						);
					})}
				</ul>
				<p className={styles.dialogFoot}>
					Updates default to Stable.{' '}
					<a href="/docs/installation#updates">
						{downloads.windows?.alpha ? 'Get Alpha updates' : 'Installation and updates'}
					</a>
					{' · '}
					<a href={RELEASES}>All releases</a>
				</p>
			</dialog>
		</section>
	);
}
