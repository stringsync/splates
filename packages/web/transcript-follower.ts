import { Disposer, type Resource } from "core/disposable";
import { Dispatcher, type Eventful } from "core/events";

export type TranscriptFollowerEvents = { changed: undefined };

/**
 * Keeps a scrollable live transcript pinned to its newest step until the user
 * scrolls up, counting unseen steps meanwhile and re-pinning at the bottom.
 */
export class TranscriptFollower
	implements Eventful<TranscriptFollowerEvents>, Resource
{
	private readonly dispatcher = new Dispatcher<TranscriptFollowerEvents>();
	readonly events = this.dispatcher.events;

	/** Step count when following stopped, or undefined while following. */
	leftAt: number | undefined = undefined;
	atTop = true;

	private pinned = true;
	private steps = 0;
	private scroller: HTMLDivElement | undefined = undefined;
	private attachment: Disposer | undefined = undefined;

	/** Keeps the current step count fresh for when the user scrolls away. */
	setSteps(steps: number): void {
		this.steps = steps;
	}

	/** Binds scroll and resize tracking to `scroller` and its `content` until disposed. */
	attach(scroller: HTMLDivElement, content: HTMLDivElement): Resource {
		this.attachment?.dispose();
		const disposer = new Disposer();
		this.attachment = disposer;
		this.scroller = scroller;

		let lastTop = scroller.scrollTop;
		let lastHeight = scroller.scrollHeight;
		const atBottom = () =>
			scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 2;
		const pin = () => {
			if (this.pinned) {
				scroller.scrollTop = scroller.scrollHeight;
			}
		};
		// A pin's own scroll event can land after new steps grew the height and
		// read as "not at bottom"; only an upward move at an unchanged height is
		// the user scrolling away.
		const onScroll = () => {
			let changed = false;
			if (atBottom()) {
				this.pinned = true;
				if (this.leftAt !== undefined) {
					this.leftAt = undefined;
					changed = true;
				}
			} else if (
				scroller.scrollTop < lastTop &&
				scroller.scrollHeight === lastHeight &&
				this.pinned
			) {
				this.pinned = false;
				this.leftAt = this.steps;
				changed = true;
			}
			const nextAtTop = scroller.scrollTop <= 0;
			if (nextAtTop !== this.atTop) {
				this.atTop = nextAtTop;
				changed = true;
			}
			lastTop = scroller.scrollTop;
			lastHeight = scroller.scrollHeight;
			if (changed) {
				this.dispatcher.dispatch("changed");
			}
		};

		pin();
		scroller.addEventListener("scroll", onScroll, { passive: true });
		disposer.defer(() => scroller.removeEventListener("scroll", onScroll));
		const observer = new ResizeObserver(pin);
		observer.observe(content);
		disposer.defer(() => observer.disconnect());
		disposer.defer(() => {
			if (this.scroller === scroller) {
				this.scroller = undefined;
			}
		});
		return disposer;
	}

	/** Resumes following and smoothly scrolls to the bottom. */
	jumpToLatest(): void {
		this.pinned = true;
		this.leftAt = undefined;
		this.dispatcher.dispatch("changed");
		this.scroller?.scrollTo({
			top: this.scroller.scrollHeight,
			behavior: "smooth",
		});
	}

	dispose(): void {
		this.attachment?.dispose();
		this.attachment = undefined;
		this.scroller = undefined;
	}
}
