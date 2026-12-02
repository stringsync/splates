import { XIcon } from "lucide-react";
import {
	type JSX,
	type ReactNode,
	type RefObject,
	useCallback,
	useContext,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { Button } from "#web/components/ui/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuTrigger,
} from "#web/components/ui/dropdown-menu.tsx";
import { cn } from "#web/lib/utils.ts";
import { ShortcutSettings, useShortcut } from "./hooks/use-shortcut";
import { PendingSpinner, useShowPending } from "./pending";
import { WidgetCard } from "./widget-card";

/** Something to do with a conversation, or a place in it to go to. */
export interface Action {
	label: string;
	icon: ReactNode;
	/** Beside the label, such as a task's +/- counts. */
	detail?: ReactNode;
	/** Null for a row that only says something, or one that opens `menu`. */
	run: (() => void) | null;
	/** Whether a write it made is pending: out of reach, with a spinner. */
	pending?: boolean;
	/** Toggle state for a stateful action row, surfaced as `aria-pressed`. */
	pressed?: boolean;
	/** The items of a menu the row opens in place of running anything. */
	menu?: ReactNode;
	/** Sizes `menu`, for items wider or more than the usual few. */
	menuClassName?: string;
}

/**
 * The thread's width, in rem, that holds the widgets docked beside its
 * messages: the widgets take `WIDGETS_ROOM` at the right, and the messages
 * keep to the middle of what is left, with at least 44rem of it.
 */
const ROOMY_REM = 61;

/**
 * What the docked widgets take from the right of the thread: their 15rem, a
 * 1rem margin clear of its scrollbar, and a gap before the messages.
 */
export const WIDGETS_ROOM = "16.75rem";

/**
 * Whether a conversation's widgets show, and where: docked beside its
 * messages where `section` leaves room for them, as the setting keeps it
 * between visits, closed to start with; elsewhere floating over the thread,
 * open only until dismissed. The shortcut and the header's button toggle
 * whichever applies.
 */
export function useWidgets(section: RefObject<HTMLElement | null>): {
	roomy: boolean;
	open: boolean;
	toggle: () => void;
	close: () => void;
} {
	const settings = useContext(ShortcutSettings);
	const docked = useSyncExternalStore(
		(changed) => settings?.events.on("changed", changed) ?? (() => {}),
		() => settings?.get("conversation.widgets") ?? false,
	);
	const [layout, setLayout] = useState({ roomy: false, floating: false });
	useLayoutEffect(() => {
		const element = section.current;
		if (element === null) {
			return;
		}
		const measure = () => {
			const rem = Number.parseFloat(
				getComputedStyle(document.documentElement).fontSize,
			);
			const roomy = element.clientWidth >= ROOMY_REM * (rem || 16);
			// Floating ones go once there is room to dock them, not to float up
			// again when it is gone.
			setLayout((was) =>
				was.roomy === roomy
					? was
					: { roomy, floating: roomy ? false : was.floating },
			);
		};
		measure();
		const resized = new ResizeObserver(measure);
		resized.observe(element);
		return () => resized.disconnect();
	}, [section]);
	const { roomy, floating } = layout;
	const toggle = () => {
		if (roomy) {
			void settings?.set("conversation.widgets", !docked);
		} else {
			setLayout((was) => ({ ...was, floating: !was.floating }));
		}
	};
	useShortcut("shortcuts.widgets", toggle);
	const close = useCallback(
		() =>
			setLayout((was) => (was.floating ? { ...was, floating: false } : was)),
		[],
	);
	return { roomy, open: roomy ? docked : floating, toggle, close };
}

/**
 * Shows a conversation's `actions` as widgets, with `children` as cards under
 * them. Docked beside the thread where `roomy`, else floating over it until
 * `onClose` is called by Escape, a click outside, or an action run.
 */
export function Widgets({
	actions,
	children,
	roomy,
	phone = false,
	open,
	onClose,
}: {
	actions: Action[];
	/** Cards stacked under the actions, such as background commands. */
	children?: ReactNode;
	roomy: boolean;
	phone?: boolean;
	open: boolean;
	onClose: () => void;
}): JSX.Element {
	const panel = useRef<HTMLElement>(null);
	const floating = !roomy;
	const fullScreen = phone && floating;
	useEffect(() => {
		if (!floating || !open) {
			return;
		}
		const key = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				onClose();
			}
		};
		// Not from the bar, whose button toggles them itself, nor from a menu
		// one of them opened, which sits outside in a portal.
		const press = (event: PointerEvent) => {
			const target = event.target as Element;
			if (
				!panel.current?.contains(target) &&
				target.closest("[data-bar-action], [data-slot$=content]") === null
			) {
				onClose();
			}
		};
		window.addEventListener("keydown", key);
		window.addEventListener("pointerdown", press);
		return () => {
			window.removeEventListener("keydown", key);
			window.removeEventListener("pointerdown", press);
		};
	}, [floating, open, onClose]);
	useEffect(() => {
		if (!fullScreen || !open) {
			return;
		}
		const previous = document.activeElement;
		panel.current
			?.querySelector<HTMLButtonElement>("[data-widgets-close]")
			?.focus();
		return () => {
			// Do not steal focus from a pane or menu opened by a widget.
			if (
				panel.current?.contains(document.activeElement) &&
				previous instanceof HTMLElement
			) {
				previous.focus();
			}
		};
	}, [fullScreen, open]);
	const run = (action: Action): Action =>
		action.run === null || !floating
			? action
			: {
					...action,
					run: () => {
						onClose();
						action.run?.();
					},
				};
	return (
		<>
			{/* Floating, a veil over the thread, so its text stays out of the
			    cards' way, as the Control Center blurs the screen behind it. */}
			{floating && !fullScreen && (
				<div
					aria-hidden
					data-widgets-veil
					className={cn(
						"absolute inset-0 z-20 bg-background/70 backdrop-blur-sm",
						"transition-[opacity,visibility] duration-200 ease-out motion-reduce:transition-none",
						open ? "opacity-100" : "invisible opacity-0",
					)}
				/>
			)}
			<section
				ref={panel}
				aria-label="widgets"
				inert={!open}
				className={cn(
					"[&_[data-card]]:my-0 [&_[data-card]]:rounded-2xl [&_[data-widget]]:rounded-2xl",
					fullScreen
						? [
								"fixed inset-0 z-20 flex flex-col bg-background pt-[env(safe-area-inset-top)]",
								!open && "hidden",
							]
						: roomy
							? [
									// Capped to the thread, so tall widgets scroll here rather than
									// stretching the page.
									"absolute top-0 right-4 z-10 flex max-h-full w-60 flex-col gap-3 overflow-y-auto overscroll-contain",
									!open && "hidden",
								]
							: [
									// Padded for the cards' shadows, which a scroller would cut
									// off, and clicked through there.
									"-top-2 -right-2 pointer-events-none absolute z-20 flex max-h-[calc(100%+0.5rem)] w-76 max-w-full flex-col gap-2.5 overflow-y-auto px-2 pt-2 pb-10 *:pointer-events-auto",
									"[&_[data-card]]:bg-background/90 [&_[data-card]]:shadow-xl [&_[data-card]]:backdrop-blur-xl [&_[data-widget]]:bg-background/90 [&_[data-widget]]:shadow-xl [&_[data-widget]]:backdrop-blur-xl",
									"origin-top-right transition-[opacity,scale,visibility] duration-200 ease-out motion-reduce:transition-none",
									open
										? "scale-100 opacity-100"
										: "invisible scale-95 opacity-0",
								],
				)}
			>
				{fullScreen && (
					<header className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-2">
						{<h2 className="font-medium">Widgets</h2>}
						<Button
							variant="ghost"
							className="min-h-12 min-w-12"
							onClick={onClose}
							data-widgets-close
						>
							<XIcon data-icon="inline-start" />
							Close
						</Button>
					</header>
				)}
				<div
					className={cn(
						"flex min-h-0 flex-col gap-3",
						fullScreen &&
							"flex-1 overflow-y-auto overscroll-contain p-4 pb-[max(1rem,env(safe-area-inset-bottom))] [&_button]:min-h-12 [&_button]:min-w-12 [&_button]:touch-manipulation [&_button]:active:bg-accent [&_[data-card]]:shrink-0 [&_[data-widget]]:shrink-0",
					)}
				>
					<WidgetCard
						as="nav"
						label="actions"
						className={actions.length === 0 ? "py-0" : undefined}
					>
						{actions.map((action) => (
							<ActionRow
								key={action.label}
								action={run(action)}
								touch={fullScreen}
							/>
						))}
					</WidgetCard>
					{children}
				</div>
			</section>
		</>
	);
}

/** One action, or a row that only says something when it has nothing to run. */
function ActionRow({
	action,
	touch,
}: {
	action: Action;
	touch: boolean;
}): JSX.Element {
	const pending = action.pending ?? false;
	const showPending = useShowPending(pending);
	const icon = showPending ? (
		<PendingSpinner shown className="size-4" />
	) : (
		action.icon
	);
	const row =
		"flex h-8 w-full items-center gap-2 px-3 text-left text-sm [&_svg]:size-4";
	const detail = action.detail && (
		<span className="text-muted-foreground">{action.detail}</span>
	);
	const button = cn(
		row,
		"transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none [&_svg]:text-muted-foreground",
	);
	if (action.menu !== undefined) {
		return (
			<DropdownMenu>
				<DropdownMenuTrigger
					render={<button type="button" className={button} />}
				>
					{action.icon}
					<span className="min-w-0 flex-1 truncate">{action.label}</span>
					{detail}
				</DropdownMenuTrigger>
				<DropdownMenuContent
					align="end"
					className={cn(
						action.menuClassName ?? "w-52",
						touch &&
							"w-[calc(100vw-2rem)] max-w-[calc(100vw-2rem)] [&_[role=menuitem]]:min-h-12 [&_[role=menuitem]]:touch-manipulation",
					)}
				>
					{action.menu}
				</DropdownMenuContent>
			</DropdownMenu>
		);
	}
	return action.run === null ? (
		<p className={cn(row, "text-muted-foreground")}>
			{action.icon}
			<span className="min-w-0 flex-1 truncate">{action.label}</span>
			{detail}
		</p>
	) : (
		<button
			type="button"
			onClick={action.run}
			disabled={pending}
			aria-busy={pending}
			aria-pressed={action.pressed}
			className={cn(button, "disabled:opacity-60")}
		>
			{icon}
			<span className="min-w-0 flex-1 truncate">{action.label}</span>
			{detail}
		</button>
	);
}
