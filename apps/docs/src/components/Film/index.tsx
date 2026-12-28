import { useEffect, useRef } from 'react';
import styles from './film.module.css';

interface FilmProps {
	/** The two encodes and the poster, as `require('…').default` like a
	 *  `Shot`'s, so the build hashes them and fails on a missing one. */
	webm: string;
	mp4: string;
	poster: string;
	/** What happens in it, for someone who does not see it. */
	label: string;
}

/**
 * A short silent film of the app (ADR-0124).
 *
 * It plays by itself, muted and looping, unless the reader asked for less
 * motion: then it waits on its poster, the last frame. The controls are there
 * either way, because a picture that moves for longer than five seconds needs
 * a way to stop it.
 */
export default function Film({ webm, mp4, poster, label }: FilmProps) {
	const video = useRef<HTMLVideoElement>(null);
	useEffect(() => {
		if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		// Refused where a browser blocks autoplay. The poster and the controls stay.
		video.current?.play().catch(() => undefined);
	}, []);
	return (
		<video
			ref={video}
			className={styles.film}
			poster={poster}
			aria-label={label}
			controls
			loop
			muted
			playsInline
			preload="metadata"
		>
			<source src={webm} type="video/webm" />
			<source src={mp4} type="video/mp4" />
		</video>
	);
}
