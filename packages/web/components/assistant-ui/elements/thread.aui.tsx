"use client";

import {
	type AssistantState,
	AuiIf,
	MessageByIndexProvider,
	SuggestionPrimitive,
	ThreadPrimitive,
	useAui,
	useAuiState,
} from "@assistant-ui/react";
import { ArrowDownIcon } from "lucide-react";
import {
	type FC,
	memo,
	type ReactNode,
	useContext,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
} from "react";
import { ThreadFollowupSuggestions } from "#web/components/assistant-ui/elements/follow-up-suggestions.aui.tsx";
import { Composer } from "#web/components/assistant-ui/elements/thread-composer.aui.tsx";
import {
	EMPTY_COMPONENTS,
	ThreadComponentsContext,
	ThreadExtrasContext,
	type ThreadProps,
} from "#web/components/assistant-ui/elements/thread-context.aui.ts";
import { ThreadMessage } from "#web/components/assistant-ui/elements/thread-message.aui.tsx";
import {
	useClearOf,
	useFollowWork,
	useHoldPlace,
	useTrackRead,
} from "#web/components/assistant-ui/elements/thread-scroll.aui.ts";
import { TooltipIconButton } from "#web/components/assistant-ui/elements/tooltip-icon-button.tsx";
import { Button } from "#web/components/ui/button.tsx";
import { carriesOn } from "#web/directives.tsx";
import { useTouch } from "#web/hooks/use-touch.ts";
import { cn } from "#web/lib/utils.ts";
import { useShowPending } from "#web/pending.tsx";

/** The composer's look: set it around a `Composer` shown outside a `Thread`. */
export const COMPOSER_LOOK: Record<string, string> = {
	"--composer-bg": "color-mix(in oklab, var(--color-muted) 30%, transparent)",
	"--composer-radius": "1rem",
	"--composer-padding": "8px",
};

export const Thread: FC<ThreadProps> = ({
	agent,
	components = EMPTY_COMPONENTS,
	autoFocus = true,
	above,
	before,
	after,
	welcome,
	below,
	controls,
	stopping,
	starting,
	mentions,
	references,
	commands,
	placeholder,
	composer,
	onRead,
	docked = false,
	welcomeAtTop = false,
	historyFailure,
	occupied = false,
}) => {
	const isEmpty = useAuiState(isNewChatView) && !occupied;

	return (
		<ThreadComponentsContext.Provider value={components}>
			<ThreadExtrasContext.Provider
				value={{
					agent,
					above,
					before,
					after,
					welcome,
					below,
					controls,
					stopping,
					starting,
					mentions,
					references,
					commands,
					placeholder,
					composer,
				}}
			>
				<ThreadRoot
					historyFailure={historyFailure}
					isEmpty={isEmpty}
					occupied={occupied}
					autoFocus={autoFocus}
					onRead={onRead}
					docked={docked}
					welcomeAtTop={welcomeAtTop}
				/>
			</ThreadExtrasContext.Provider>
		</ThreadComponentsContext.Provider>
	);
};
// vet-ignore objects-over-callbacks: a React component's props, which are how React passes events
const ThreadRoot: FC<{
	historyFailure?: ReactNode;
	isEmpty: boolean;
	autoFocus: boolean;
	onRead: ((read: number) => void) | undefined;
	docked: boolean;
	welcomeAtTop: boolean;
	occupied: boolean;
}> = ({
	isEmpty,
	autoFocus,
	onRead,
	docked,
	welcomeAtTop,
	historyFailure,
	occupied,
}) => {
	const isNew = (s: AssistantState) => !occupied && isNewChatView(s);
	const { Welcome = ThreadWelcome } = useContext(ThreadComponentsContext);
	const historyReady = useAuiState((s) => !s.thread.isLoading);
	const { welcome, below, composer, before, after } =
		useContext(ThreadExtrasContext);
	const viewport = useRef<HTMLDivElement>(null);
	// A finger taps the composer when it means to type: focus raises the
	// keyboard over half the page.
	const touch = useTouch();
	// What the current task card beside the thread reads its cards against.
	// Every scroll jumps rather than glides: assistant-ui scrolls a new message
	// to the top with `behavior: "smooth"`, which no stylesheet can override.
	useEffect(() => {
		const element = viewport.current;
		if (element === null) {
			return;
		}
		// vet-ignore no-monkeypatching: assistant-ui calls element.scrollTo with behavior "smooth" and exposes no option to disable it
		element.scrollTo = (target?: ScrollToOptions | number, y?: number) =>
			(
				HTMLElement.prototype.scrollTo as (
					this: HTMLElement,
					options: ScrollToOptions,
				) => void
			).call(
				element,
				typeof target === "number"
					? { left: target, top: y ?? 0, behavior: "instant" }
					: { ...target, behavior: "instant" },
			);
		return () => {
			delete (element as Partial<HTMLDivElement>).scrollTo;
		};
	}, []);
	useTrackRead(viewport, onRead);
	useFollowWork(viewport);
	useHoldPlace(viewport);
	const footer = useRef<HTMLDivElement>(null);
	useClearOf(viewport, footer);

	return (
		<ThreadPrimitive.Root
			className="aui-root aui-thread-root bg-background @container flex h-full flex-col"
			style={{
				["--thread-max-width" as string]: "48rem",
				...COMPOSER_LOOK,
			}}
		>
			<ThreadPrimitive.Viewport
				ref={viewport}
				// Late media and cards must keep the bottom in view after opening.
				autoScroll
				turnAnchor="bottom"
				data-slot="aui_thread-viewport"
				// Clear of what sits over its right, such as docked widgets, which
				// set `--thread-inset-end`, so the messages center beside them; and
				// of the padding it reaches across, `--thread-bleed-end`, so its
				// scrollbar sits at the edge while the messages stay put.
				className="relative -me-(--thread-bleed-end,0px) flex min-h-0 flex-1 flex-col overflow-x-clip overflow-y-scroll overscroll-x-none pe-[calc(var(--thread-inset-end,0px)+var(--thread-bleed-end,0px))]"
			>
				<div
					className={cn(
						// A phone's messages reach as wide as the composer: half the
						// padding here, and the other half on the composer's footer.
						"mx-auto flex w-full max-w-(--thread-max-width) flex-1 flex-col px-4 pt-4 max-md:px-2",
						// A set distance down, not centered, so the welcome stays put
						// as what sits below it grows; docked, it centers over the
						// composer, which stays put instead.
						isEmpty && !docked && "pt-[20dvh]",
					)}
				>
					<AuiIf condition={isNew}>
						{docked ? (
							// At the top, a turn's gap below it keeps it off the footer
							// once it fills the screen, as a thread's first message would.
							<div className={welcomeAtTop ? "mb-auto pb-6" : "my-auto"}>
								{welcome ?? <Welcome />}
							</div>
						) : (
							(welcome ?? <Welcome />)
						)}
					</AuiIf>
					<AuiIf condition={isHistoryLoadingView}>
						{historyFailure ?? <ThreadHistoryLoading />}
					</AuiIf>
					<AuiIf condition={(s) => !isHistoryLoadingView(s)}>
						{historyFailure}
					</AuiIf>

					{before !== undefined && (
						<div className="mb-6 flex flex-col gap-3 empty:hidden">
							{before}
						</div>
					)}

					<ThreadLoadEarlier viewport={viewport} />

					<div
						data-slot="aui_message-group"
						// Margins, not a gap, so a card's own margin collapses into the
						// space between turns rather than adding to it.
						className={cn(
							"mb-14 empty:hidden [&>*+*]:mt-6",
							historyReady &&
								"fade-in animate-in duration-200 ease-out motion-reduce:animate-none",
						)}
					>
						<ThreadTurns />
						{after !== undefined && <div className="empty:hidden">{after}</div>}
					</div>

					<ThreadPrimitive.ViewportFooter
						ref={footer}
						className={cn(
							"aui-thread-viewport-footer bg-background flex flex-col gap-4 overflow-visible pb-2 max-md:px-2",
							// Above a user message, which sticks at z-10, so one passing
							// behind the footer does not show over the composer.
							(!isEmpty || docked) &&
								"sticky bottom-0 z-20 mt-auto rounded-t-(--composer-radius)",
						)}
					>
						<ThreadScrollToBottom />
						<ThreadFollowupSuggestions />
						<ThreadAbove />
						{composer ?? <Composer autoFocus={autoFocus && !touch} />}
						<AuiIf condition={(s) => isNew(s) && s.composer.isEmpty}>
							<ThreadSuggestions />
						</AuiIf>
						<AuiIf condition={isNew}>{below}</AuiIf>
					</ThreadPrimitive.ViewportFooter>
				</div>
			</ThreadPrimitive.Viewport>
		</ThreadPrimitive.Root>
	);
};
/**
 * The thread's messages, a box for each turn: the person's message and every
 * reply up to their next one. A turn's box is what holds its message stuck
 * atop the thread while the reply is read, until the box scrolls out and the
 * next turn's message pushes it along. A bare line, as a checkpoint is, opens
 * no turn of its own, so it never pushes the stuck message out.
 */
// Streaming changes the runtime's message scopes directly. Rebuilding every
// provider from the parent also wakes settled messages on each delta.
export const Transcript: FC<{ components: ThreadProps["components"] }> = ({
	components,
}) => (
	<ThreadComponentsContext.Provider value={components ?? EMPTY_COMPONENTS}>
		<ThreadTurns compact />
	</ThreadComponentsContext.Provider>
);

const ThreadTurns: FC<{ compact?: boolean }> = memo(function ThreadTurns({
	compact = false,
}) {
	const roster = useAuiState((s) =>
		s.thread.messages
			.map(
				(each) =>
					`${!compact && carriesOn(each) ? "line" : each.role} ${each.id}`,
			)
			.join("\n"),
	);
	const turns = useMemo(() => {
		const all: { id: string; index: number }[][] = [];
		roster.split("\n").forEach((line, index) => {
			if (line === "") {
				return;
			}
			const [role, id = ""] = line.split(" ");
			const last = all.at(-1);
			if (role === "user" || last === undefined) {
				all.push([{ id, index }]);
			} else {
				last.push({ id, index });
			}
		});
		return all;
	}, [roster]);
	return turns.map((turn) => (
		<div
			key={turn[0]?.id}
			data-slot="aui_turn"
			// Margins, as between turns, so cards sit as far apart across
			// messages as within one. The 2rem below a stuck message is what
			// keeps its fade clear of the reply, on a wide thread, the only one
			// it sticks atop.
			className={
				compact
					? "[&>*+*]:mt-3 [&>[data-role=assistant]>div]:px-0"
					: "[&>*+*]:mt-6 md:[&>[data-sticks]+*]:mt-8"
			}
		>
			{turn.map(({ id, index }) => (
				<MessageByIndexProvider key={id} index={index}>
					<ThreadMessage />
				</MessageByIndexProvider>
			))}
		</div>
	));
});
const FOCUSABLE_SELECTOR =
	"a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [contenteditable='true'], [tabindex]:not([tabindex='-1']):not([disabled])";
const nextFocusable = (start: Element) => {
	for (
		let element = start.nextElementSibling;
		element;
		element = element.nextElementSibling
	) {
		const target = element.matches(FOCUSABLE_SELECTOR)
			? element
			: element.querySelector(FOCUSABLE_SELECTOR);
		if (target instanceof HTMLElement) {
			return target;
		}
	}
	return null;
};
const ThreadLoadEarlier: FC<{
	viewport: React.RefObject<HTMLDivElement | null>;
}> = ({ viewport }) => {
	const aui = useAui();
	const earlier = useAuiState((s) => s.thread.hasEarlier);
	const marker = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const root = viewport.current;
		const target = marker.current;
		if (!earlier || root === null || target === null) return;
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting))
					void aui.thread.loadEarlier();
			},
			{ root },
		);
		observer.observe(target);
		return () => observer.disconnect();
	}, [aui, earlier, viewport]);
	const visible = useAuiState(
		(s) => s.thread.hasEarlier || s.thread.isLoadingEarlier,
	);
	const loading = useAuiState((s) => s.thread.isLoadingEarlier);
	const slotRef = useRef<HTMLDivElement>(null);
	const focusedRef = useRef<Element | null>(null);

	// The last page removes the button; a keyboard user on it continues from the
	// next control in tab order rather than from the document body.
	useLayoutEffect(() => {
		const focused = focusedRef.current;
		const slot = slotRef.current;
		if (visible || !focused || focused.isConnected || !slot) {
			return;
		}
		focusedRef.current = null;
		const active = document.activeElement;
		if (active && active !== document.body) {
			return;
		}
		nextFocusable(slot)?.focus();
	}, [visible]);

	return (
		<div
			ref={slotRef}
			className="contents"
			onFocus={(event) => {
				focusedRef.current = event.target;
			}}
		>
			<div ref={marker} aria-hidden className="h-px shrink-0" />
			<span role="status" className="sr-only">
				{loading ? "Loading earlier messages" : ""}
			</span>
			{visible && (
				<ThreadPrimitive.LoadEarlier
					render={
						<Button
							variant="ghost"
							size="sm"
							data-slot="aui_thread-load-earlier"
							className="aui-thread-load-earlier text-muted-foreground mb-6 self-center rounded-full"
						/>
					}
				>
					<span className={cn(loading && "shimmer")}>
						{loading ? "Loading earlier messages" : "Load earlier messages"}
					</span>
				</ThreadPrimitive.LoadEarlier>
			)}
		</div>
	);
};
const ThreadScrollToBottom: FC = () => {
	return (
		<ThreadPrimitive.ScrollToBottom
			render={
				<TooltipIconButton
					tooltip="Scroll to bottom"
					variant="outline"
					className="aui-thread-scroll-to-bottom dark:border-border dark:bg-background dark:hover:bg-accent absolute -top-12 z-10 self-center rounded-full p-4 disabled:invisible"
				/>
			}
		>
			<ArrowDownIcon />
		</ThreadPrimitive.ScrollToBottom>
	);
};
const ThreadWelcome: FC = () => {
	return (
		<div className="aui-thread-welcome-root mb-6 flex flex-col px-2">
			<p className="aui-thread-welcome-message-inner fade-in slide-in-from-bottom-1 animate-in fill-mode-both text-2xl font-medium tracking-tight duration-200">
				How can I help you today?
			</p>
		</div>
	);
};
const ThreadSuggestions: FC = () => {
	return (
		<div className="aui-thread-welcome-suggestions flex w-full flex-col empty:hidden">
			<ThreadPrimitive.Suggestions>
				{() => <ThreadSuggestionItem />}
			</ThreadPrimitive.Suggestions>
		</div>
	);
};
const ThreadSuggestionItem: FC = () => {
	return (
		<div className="aui-thread-welcome-suggestion-display fade-in slide-in-from-bottom-2 animate-in fill-mode-both duration-200">
			<SuggestionPrimitive.Trigger
				send
				render={
					<button
						type="button"
						className="aui-thread-welcome-suggestion group hover:bg-foreground/[0.03] focus-visible:ring-ring/50 flex w-full items-baseline gap-2.5 rounded-md px-2 py-2 text-start text-sm transition-colors outline-none focus-visible:ring-1 motion-reduce:transition-none"
					/>
				}
			>
				<span
					aria-hidden
					className="text-muted-foreground/60 group-hover:text-foreground font-mono text-xs transition-colors motion-reduce:transition-none"
				>
					{">"}
				</span>
				<span className="min-w-0 flex-1 truncate">
					<SuggestionPrimitive.Title className="aui-thread-welcome-suggestion-text-1 text-foreground" />{" "}
					<SuggestionPrimitive.Description className="aui-thread-welcome-suggestion-text-2 text-muted-foreground empty:hidden" />
				</span>
			</SuggestionPrimitive.Trigger>
		</div>
	);
};
const ThreadAbove: FC = () => {
	const { above } = useContext(ThreadExtrasContext);
	return above ?? null;
};

// Startup exposes a loading placeholder thread; treat it as a new chat so
// the composer mounts centered. Loads after startup keep the docked layout.
const isNewChatView = (s: AssistantState) =>
	s.thread.messages.length === 0 &&
	(!s.thread.isLoading || s.threads.isLoading);
// A switched thread that is still fetching its history waits before showing progress.
const isHistoryLoadingView = (s: AssistantState) =>
	s.thread.messages.length === 0 &&
	s.thread.isLoading &&
	!s.thread.isDisabled &&
	!s.threads.isLoading;
const ThreadHistoryLoading: FC = () => {
	const shown = useShowPending(true, 1000);
	return (
		<div className="flex flex-1 items-center justify-center">
			{shown && (
				<div data-slot="aui_thread-history-loading" role="status">
					<span className="sr-only">Loading conversation</span>
					<span
						aria-hidden
						className="shimmer text-sm text-muted-foreground motion-reduce:animate-none"
					>
						Loading
					</span>
				</div>
			)}
		</div>
	);
};
