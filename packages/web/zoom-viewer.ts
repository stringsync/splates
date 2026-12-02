import { Disposer, type Resource } from "core/disposable";
import { Dispatcher, type Eventful } from "core/events";
import PhotoSwipe from "photoswipe";

/** How the image sits on screen: across the screen's width, or all of it in view. */
export type Fit = "width" | "all";

export type ZoomViewerEvents = { changed: undefined };

/**
 * Coordinates image measurement, PhotoSwipe lifecycle, and tall-image fit mode
 * for `ZoomableImage`.
 */
export class ZoomViewer implements Eventful<ZoomViewerEvents>, Resource {
	private readonly dispatcher = new Dispatcher<ZoomViewerEvents>();
	readonly events = this.dispatcher.events;

	size: { width: number; height: number } | undefined = undefined;
	failed = false;
	/** How a tall image sits, `undefined` for one that fits on screen as it is. */
	fit: Fit | undefined = undefined;

	private host: HTMLDivElement | undefined = undefined;
	private pswp: PhotoSwipe | undefined = undefined;
	private disposed = false;

	constructor(
		private readonly src: string,
		private readonly alt: string,
		private readonly vector: boolean,
	) {}

	/** Binds the viewer to its host element, opening PhotoSwipe once sized, until disposed. */
	attach(host: HTMLDivElement): Resource {
		this.host = host;
		if (this.size !== undefined) {
			this.openPhotoSwipe();
		}
		const disposer = new Disposer();
		disposer.defer(() => {
			this.closePhotoSwipe();
			if (this.host === host) {
				this.host = undefined;
			}
		});
		return disposer;
	}

	/** Records the loaded image's natural dimensions and opens PhotoSwipe. */
	onImageLoad(image: HTMLImageElement): void {
		if (this.disposed) {
			return;
		}
		const { naturalWidth: width, naturalHeight: height } = image;
		const host = this.host;
		// PhotoSwipe never fits an image larger than its own size, and a
		// browser sizes an SVG with no width of its own to 300 pixels.
		const scale =
			this.vector && host !== undefined && width > 0 && height > 0
				? Math.max(
						1,
						Math.min(host.clientWidth / width, host.clientHeight / height),
					)
				: 1;
		this.size = { width: width * scale, height: height * scale };
		this.openPhotoSwipe();
		this.dispatcher.dispatch("changed");
	}

	/** Marks the image as failed to load. */
	onImageError(): void {
		if (this.disposed) {
			return;
		}
		this.failed = true;
		this.dispatcher.dispatch("changed");
	}

	/** Switches a tall image between Fit width and Fit all. */
	applyFit(to: Fit): void {
		const slide = this.pswp?.currSlide;
		if (!slide) {
			return;
		}
		slide.zoomTo(levelOf(slide.zoomLevels, to), undefined, 0);
		if (to === "width") {
			slide.panTo(slide.pan.x, slide.bounds.min.y);
		}
		this.fit = to;
		this.dispatcher.dispatch("changed");
	}

	dispose(): void {
		this.disposed = true;
		this.closePhotoSwipe();
		this.host = undefined;
	}

	private openPhotoSwipe(): void {
		const host = this.host;
		const size = this.size;
		if (this.disposed || host === undefined || size === undefined) {
			return;
		}
		this.closePhotoSwipe();
		const mobile = () => window.matchMedia("(max-width: 767px)").matches;
		const pswp = new PhotoSwipe({
			dataSource: [{ src: this.src, alt: this.alt, ...size }],
			appendToEl: host,
			getViewportSizeFn: () => ({ x: host.clientWidth, y: host.clientHeight }),
			// Open on the whole image; double tap steps in at the tapped point and
			// a pinch moves freely between there and the maximum.
			initialZoomLevel: (zoom) => levelOf(zoom, defaultFit(zoom)),
			secondaryZoomLevel: (zoom) => Math.max(1, zoom.fit * 2.5),
			// PhotoSwipe springs a pinch released past this back to it, so on a phone
			// it sits well beyond where a pinch ends.
			maxZoomLevel: (zoom) =>
				mobile() ? Math.max(4, zoom.fill * 8) : Math.max(2, zoom.fill * 4),
			padding: { top: 0, right: 0, bottom: 0, left: 0 },
			bgOpacity: 0,
			showHideAnimationType: "none",
			trapFocus: false,
			returnFocus: false,
			escKey: false,
			arrowKeys: false,
			close: false,
			zoom: false,
			counter: false,
			arrowPrev: false,
			arrowNext: false,
			pinchToClose: false,
			closeOnVerticalDrag: false,
			clickToCloseNonZoomable: false,
			bgClickAction: false,
			tapAction: false,
			imageClickAction: "zoom",
			doubleTapAction: "zoom",
		});
		pswp.on("wheel", (event) => {
			const wheel = event.originalEvent;
			if (!wheel.metaKey || wheel.ctrlKey) {
				return;
			}
			event.preventDefault();
			const slide = pswp.currSlide;
			if (!slide?.isZoomable()) {
				return;
			}
			// Command-scroll follows the opposite direction to PhotoSwipe's
			// Control-scroll/pinch, with the same sensitivity for each wheel unit.
			let delta = wheel.deltaY * 0.002;
			if (wheel.deltaMode === 1) {
				delta = wheel.deltaY * 0.05;
			} else if (wheel.deltaMode === 2) {
				delta = wheel.deltaY;
			}
			slide.zoomTo(slide.currZoomLevel * 2 ** delta, {
				x: wheel.clientX,
				y: wheel.clientY,
			});
		});
		pswp.on("firstZoomPan", (event) => {
			if (this.disposed) {
				return;
			}
			const zoom = event.slide.zoomLevels;
			if (!isTall(zoom)) {
				this.fit = undefined;
				this.dispatcher.dispatch("changed");
				return;
			}
			const initial = defaultFit(zoom);
			if (initial === "width") {
				// Start at its top, as a page is read.
				// PhotoSwipe's `min` pan is the image's top edge at the top of the screen.
				event.slide.pan.y = event.slide.bounds.min.y;
			}
			this.fit = initial;
			this.dispatcher.dispatch("changed");
		});
		pswp.init();
		// Avoid a nested dialog: Base UI supplies the accessible name and focus trap.
		pswp.element?.removeAttribute("role");
		this.pswp = pswp;
	}

	private closePhotoSwipe(): void {
		this.pswp?.destroy();
		this.pswp = undefined;
	}
}

/**
 * How far to zoom `slide` to sit as `fit` says: `width` spans the screen's
 * width (never past the image's own size), `all` shows the whole image.
 */
function levelOf(
	zoom: {
		fit: number;
		panAreaSize: { x: number; y: number } | null;
		elementSize: { x: number } | null;
	},
	fit: Fit,
): number {
	if (fit === "all" || !zoom.panAreaSize || !zoom.elementSize) {
		return zoom.fit;
	}
	return Math.max(
		zoom.fit,
		Math.min(1, zoom.panAreaSize.x / zoom.elementSize.x),
	);
}

/**
 * Whether an image fit whole on screen would be much narrower than it can be,
 * as a tall full-page capture is, so the Fit width / Fit all toggle is useful.
 */
function isTall(zoom: Parameters<typeof levelOf>[0]): boolean {
	return levelOf(zoom, "width") > zoom.fit * 1.25;
}

/**
 * How an image opens: across the width when it is much taller than a portrait
 * viewport (like a phone), and whole in a wider landscape viewport so it is
 * not blown up past the screen.
 */
function defaultFit(zoom: Parameters<typeof levelOf>[0]): Fit {
	if (
		isTall(zoom) &&
		zoom.panAreaSize &&
		zoom.panAreaSize.x <= zoom.panAreaSize.y
	) {
		return "width";
	}
	return "all";
}
