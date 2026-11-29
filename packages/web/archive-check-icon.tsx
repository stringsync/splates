import { type JSX, type SVGProps, useId } from "react";

/**
 * Lucide's archive box in the current color with a green check badge on its
 * bottom-right corner, the box cut away around the badge so the two stay
 * apart at small sizes: a conversation that will archive once its task
 * merges. Always decorative, so hidden from assistive tech.
 */
export function ArchiveCheckIcon({
	className,
	...props
}: SVGProps<SVGSVGElement>): JSX.Element {
	const mask = useId();
	return (
		<svg
			xmlns="http://www.w3.org/2000/svg"
			width="24"
			height="24"
			viewBox="-1 -1 26 26"
			aria-hidden="true"
			className={className}
			{...props}
		>
			<defs>
				<mask id={mask}>
					<rect x="-1" y="-1" width="26" height="26" fill="#fff" />
					<circle cx="18.5" cy="18.5" r="6.5" fill="#000" />
				</mask>
			</defs>
			<g
				fill="none"
				stroke="currentColor"
				strokeWidth="2"
				strokeLinecap="round"
				strokeLinejoin="round"
				mask={`url(#${mask})`}
			>
				<rect width="20" height="5" x="2" y="3" rx="1" />
				<path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" />
				<path d="M10 12h4" />
			</g>
			<circle cx="18.5" cy="18.5" r="5" fill="var(--success)" />
			<path
				d="m16.3 18.6 1.5 1.5 2.9-3"
				fill="none"
				stroke="var(--background)"
				strokeWidth="1.6"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}
