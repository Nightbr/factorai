import * as React from 'react';
import { Toaster as Sonner, toast } from 'sonner';

/**
 * Where transient messages appear (ADR-0065). Mount exactly one, inside the
 * app; `toast` can then be called from anywhere, including code that is not a
 * component — which is why it is sonner rather than a Radix primitive with a
 * store of our own.
 *
 * Unstyled and dressed in the palette's tokens, so a toast is a floating
 * surface like a popover (DESIGN.md, Elevation & Depth): `popover` ground,
 * hairline border, the `-md` shadow step. Every colour is a token, so it follows
 * the theme by itself, and sonner's own `theme` is fixed. Its stylesheet is
 * outside every cascade layer and colours the description and the close button
 * for that theme, which is why those two are marked important.
 *
 * `data-toaster` is on the page for as long as this is mounted, toast or no
 * toast: it is how code outside React asks whether a toast would be seen, and
 * how a dialog tells a press on a toast from a press on the page behind it.
 */
function Toaster(props: React.ComponentProps<typeof Sonner>) {
	return (
		<div data-toaster className="contents">
			<Sonner
				theme="dark"
				position="bottom-right"
				toastOptions={{
					unstyled: true,
					classNames: {
						// `pointer-events-auto`: an open modal turns them off on the body, and a
						// toast that stays until it is closed has to take the click. The last
						// rule: a toast behind another is cut to its height, and sonner hides
						// the contents of the styled ones only.
						toast:
							'pointer-events-auto flex w-[356px] items-start gap-2 rounded-md border border-border bg-popover p-3 text-popover-foreground text-sm shadow-md [&[data-expanded=false][data-front=false]>*]:opacity-0',
						title: 'font-medium',
						// A content column that may shrink, and a description that breaks
						// anywhere: update failures carry a URL with no spaces in it.
						content: 'min-w-0 flex-1',
						description: 'mt-0.5 text-muted-foreground! text-xs [overflow-wrap:anywhere]',
						icon: 'mt-0.5 shrink-0',
						error: '[&_[data-icon]]:text-destructive',
						// Sonner positions its close button absolutely even unstyled, off the
						// corner of a card we do not draw; `!` puts it back in the row.
						closeButton:
							'static! order-last size-5! shrink-0 transform-none! rounded-sm border-0! bg-transparent! text-muted-foreground! opacity-70 hover:opacity-100 [&_svg]:size-3.5',
						actionButton:
							'shrink-0 rounded-sm bg-secondary px-2 py-0.5 text-secondary-foreground text-xs',
					},
				}}
				{...props}
			/>
		</div>
	);
}

export { Toaster, toast };
