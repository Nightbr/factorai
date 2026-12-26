import { diffSpans, type CodeSpan } from '@components/viewer/diffSpans';
import { currentTheme, onThemeChange } from '@lib/theme';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';

/**
 * Code outside an editor, in the viewer's own syntax colours (F3, F7).
 *
 * Monaco arrives through a dynamic import, so a conversation with no labelled
 * code never loads it. The plain text is on screen until the colours land.
 * Only colour changes then, so nothing reflows under the reader.
 *
 * The text in the DOM is always exactly `source`: a selection and the copy
 * button both read it from there.
 */
export function HighlightedCode({
	source,
	language,
}: {
	source: string;
	/** The fence's label, or null for text with no grammar. */
	language: string | null;
}) {
	const theme = useSyncExternalStore(onThemeChange, currentTheme);
	const diff = useMemo(
		() => (language === 'diff' || language === 'patch' ? diffSpans(source) : null),
		[language, source],
	);
	const [colored, setColored] = useState<{ source: string; spans: CodeSpan[] } | null>(null);

	useEffect(() => {
		if (!language || diff) return;
		let live = true;
		import('@components/viewer/monaco')
			.then((viewer) => viewer.colorSpans(source, language))
			.then((spans) => {
				if (live) setColored(spans && { source, spans });
			})
			// Colour is a bonus on text that is already readable.
			.catch((error: unknown) => console.warn('Could not highlight code', error));
		return () => {
			live = false;
		};
		// `theme`: Monaco numbers its token classes per theme.
	}, [diff, language, source, theme]);

	const spans = diff ?? (language && colored?.source === source ? colored.spans : null);
	if (!spans) return source;
	return spans.map((span) => (
		<span key={span.at} className={span.className}>
			{span.text}
		</span>
	));
}
