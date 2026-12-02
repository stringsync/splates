import { useDisposerEffect, useReactive, useResource } from "core/react";
import { type JSX, useEffect, useRef } from "react";
import { cn } from "#web/lib/utils.ts";
import { type Fit, ZoomViewer } from "./zoom-viewer";

export type { Fit };

/** Lifted fit state so a caller's chrome (such as the lightbox top bar) can control tall-image fit. */
export interface FitControl {
	fit: Fit;
	setFit: (to: Fit) => void;
}

/**
 * An image that opens whole, to explore with pinch, drag, scroll and double
 * tap. A tall one offers Fit width and Fit all to switch between spanning the
 * screen's width and seeing all of it, opening at Fit width in a portrait
 * viewport and Fit all in a wider one. Mark an SVG `vector` so it opens
 * filling the screen rather than at its own, often small, size.
 */
export function ZoomableImage({
	src,
	alt,
	vector = false,
	onFitControl,
	className,
}: {
	src: string;
	alt: string;
	vector?: boolean;
	/** When supplied, hands the tall-image Fit toggle to the caller's chrome instead of floating it over the image. */
	onFitControl?: (control: FitControl | null) => void;
	className?: string;
}): JSX.Element {
	const box = useRef<HTMLDivElement>(null);
	const fitControlRef = useRef(onFitControl);
	fitControlRef.current = onFitControl;
	const viewer = useResource(
		() => new ZoomViewer(src, alt, vector),
		[src, alt, vector],
	);
	const { size, failed, fit } = useReactive(
		viewer,
		(each) => ({ size: each.size, failed: each.failed, fit: each.fit }),
		["changed"],
	);

	useDisposerEffect(
		(disposer) => {
			const host = box.current;
			if (host !== null) {
				disposer.use(viewer.attach(host));
			}
		},
		[viewer],
	);

	useEffect(() => {
		const notify = fitControlRef.current;
		if (!notify) {
			return;
		}
		if (size !== undefined && fit !== undefined) {
			notify({ fit, setFit: (to) => viewer.applyFit(to) });
		} else {
			notify(null);
		}
	}, [viewer, size, fit]);

	useEffect(() => () => fitControlRef.current?.(null), []);

	return (
		<div
			ref={box}
			className={cn(
				"splates-image-viewer relative w-full overflow-hidden",
				className,
			)}
		>
			{size === undefined && (
				<img
					src={src}
					alt={alt}
					className="h-full w-full object-contain"
					onLoad={(event) => viewer.onImageLoad(event.currentTarget)}
					onError={() => viewer.onImageError()}
				/>
			)}
			{failed && (
				<p role="alert" className="p-4">
					The image could not be loaded. Try opening it in a new tab.
				</p>
			)}
			{onFitControl === undefined &&
				size !== undefined &&
				fit !== undefined && (
					<div className="absolute right-[max(0.75rem,env(safe-area-inset-right))] bottom-3 z-10 flex overflow-hidden rounded-md border border-white/25 bg-black/60 text-xs">
						{(["width", "all"] as const).map((to) => (
							<button
								key={to}
								type="button"
								aria-pressed={fit === to}
								onClick={() => viewer.applyFit(to)}
								className={cn(
									"px-2.5 py-1.5 font-medium",
									fit === to ? "bg-white text-black" : "text-white",
								)}
							>
								{to === "width" ? "Fit width" : "Fit all"}
							</button>
						))}
					</div>
				)}
		</div>
	);
}
