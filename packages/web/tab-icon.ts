import { useEffect } from "react";

/**
 * The stacked-plate buddy of `index.html`, awake, with a yellow dot at its
 * top right cut clear of the plates by a gap, for while agents wait on you.
 */
export const WAITING_ICON = svg(
	"<mask id='gap'><rect width='32' height='32' fill='white'/><circle cx='25' cy='7' r='8' fill='black'/></mask><g mask='url(#gap)'><rect x='4' y='11' width='24' height='17' rx='6' fill='#18181d' stroke='rgba(255,255,255,0.2)' stroke-width='1.2'/><rect x='3' y='6' width='26' height='19' rx='6.5' fill='#2c2c34' stroke='rgba(255,255,255,0.28)' stroke-width='1.2'/><rect x='11.8' y='12.2' width='2.8' height='5.6' rx='1.4' fill='#f4f4f5'/><rect x='17.4' y='12.2' width='2.8' height='5.6' rx='1.4' fill='#f4f4f5'/></g><circle cx='25' cy='7' r='6' fill='#facc15'/>",
);

/**
 * Sets the tab's icon for whoever has the page in the background: grayed
 * and asleep while the server is `offline`, dotted yellow while agents are
 * `waiting` on you, and `index.html`'s own otherwise.
 */
export function useTabIcon(given: {
	offline: boolean;
	waiting: boolean;
}): void {
	const shown = tabIcon(given);
	useEffect(() => {
		const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
		if (icon === null || shown === undefined) {
			return;
		}
		const awake = icon.href;
		icon.href = shown;
		return () => {
			icon.href = awake;
		};
	}, [shown]);
}

/**
 * The icon the tab shows in place of `index.html`'s, the sleeping one
 * winning over the dot, or undefined to keep the page's own.
 */
export function tabIcon({
	offline,
	waiting,
}: {
	offline: boolean;
	waiting: boolean;
}): string | undefined {
	if (offline) {
		return OFFLINE_ICON;
	}
	return waiting ? WAITING_ICON : undefined;
}

/** The stacked-plate buddy dimmed with closed sleeping eyes. */
const OFFLINE_ICON = svg(
	"<rect x='4' y='11' width='24' height='17' rx='6' fill='#18181d' stroke='rgba(255,255,255,0.14)' stroke-width='1.2'/><rect x='3' y='6' width='26' height='19' rx='6.5' fill='#2c2c34' stroke='rgba(255,255,255,0.22)' stroke-width='1.2'/><line x1='11.5' y1='15.5' x2='14.5' y2='15.5' stroke='#a1a1aa' stroke-width='1.8' stroke-linecap='round'/><line x1='17.5' y1='15.5' x2='20.5' y2='15.5' stroke='#a1a1aa' stroke-width='1.8' stroke-linecap='round'/>",
	" opacity='0.55'",
);

/** A 32-unit square SVG of `body` as a data URL. */
function svg(body: string, attributes = ""): string {
	return `data:image/svg+xml,${encodeURIComponent(
		`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32' fill='none'${attributes}>${body}</svg>`,
	)}`;
}
