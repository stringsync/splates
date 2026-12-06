import type { Snapshot } from "@splates/server/tasks";
import { MenuIcon, SquarePenIcon } from "lucide-react";
import {
	type CSSProperties,
	type JSX,
	type ReactNode,
	useEffect,
	useRef,
	useState,
} from "react";
import { useCheckpoint } from "./checkpoint";
import { NEW } from "./conversation-address";
import type { ConversationFeed } from "./conversation-feed";
import type { Drafts } from "./drafts";
import { OfflineBanner, useFreshness } from "./freshness";
import type { Move } from "./page-address";
import { pageArea } from "./page-areas";
import type { PageMenu } from "./page-menu";
import type { Page } from "./page-route";
import { Drawer } from "./phone-drawer";
import { Inbox } from "./phone-inbox";
import { Screen } from "./phone-screen";
import { WaitingBadge } from "./phone-thread";
import { ProjectSwitcher } from "./projects";
import { SystemStatus } from "./system-status";
import type { Terminals } from "./terminals";
import { BarButton, TopBarFrame } from "./top-bar";

/**
 * Show the app on a phone with a header, inbox and navigation drawer. Pass the
 * current page's content as `body` and handle navigation through `go`.
 */
export function PhoneApp({
	page,
	open,
	go,
	name,
	header,
	outdated,
	offline,
	body,
	available,
	waiting,
	snapshot,
	talk,
	drafts,
	terminals,
	pageMenu,
	onSettings,
}: {
	page: Page;
	/** The conversation open, by its address, or null. */
	open: string | null;
	go: (page: Page, conversation?: string | null, how?: Move) => void;
	/** The project's name. */
	name: string;
	/** The server's header, which heads the drawer. */
	header: ReactNode;
	/** Why a newer splates has the server refusing, or null. */
	outdated: string | null;
	/** Whether the server stopped answering, said beside the name. */
	offline: boolean;
	/** The page shown, or what says it is on its way. */
	body: ReactNode;
	/** Whether `splates server` holds conversations. */
	available: boolean;
	/** The agents waiting on you. */
	waiting: number;
	snapshot: Snapshot | null;
	talk: ConversationFeed;
	drafts: Drafts;
	terminals: Terminals;
	pageMenu: PageMenu;
	onSettings: () => void;
}): JSX.Element {
	// The inbox is home; an open conversation takes the whole screen with its
	// own way back, and every other page sits under a bar whose menu opens the
	// drawer. How many agents wait on you marks the way out of every screen but
	// the inbox. The project is every bar's title, which switches it, with a
	// breadcrumb row under it and a pen to start a conversation; every bar's
	// kebab holds the page menu, and the server's status past offline is the
	// drawer's.
	const [drawer, setDrawer] = useState(false);
	// Closed on a switch of project, picked in it or not.
	const [of, setOf] = useState(talk);
	if (of !== talk) {
		setOf(talk);
		setDrawer(false);
	}
	const openNew = (open: string = NEW) => go("conversations", open);
	const [slot, setSlot] = useState<HTMLElement | null>(null);
	const [titleSlot, setTitleSlot] = useState<HTMLElement | null>(null);
	const [bannerSlot, setBannerSlot] = useState<HTMLElement | null>(null);
	const [headerHeight, setHeaderHeight] = useState<number | null>(null);
	useEffect(() => {
		if (titleSlot === null) {
			return;
		}
		const measure = () => {
			if (titleSlot.offsetHeight > 0) {
				setHeaderHeight(titleSlot.offsetHeight);
			}
		};
		measure();
		const resized = new ResizeObserver(measure);
		resized.observe(titleSlot);
		return () => resized.disconnect();
	}, [titleSlot]);
	const showPageHeader = page !== "welcome";
	const compactBand = showPageHeader && pageArea(page).compact;
	useHomeIsInbox(page, go);
	const menu = () => setDrawer(true);
	// The page menu, in every bar's kebab, so it is always at hand.
	// The drawer's header says more, as why the server is outdated, and what
	// merges and queues.
	const { unreachable, signedOut, reason } = useFreshness();
	const { restartBusy } = useCheckpoint();
	const kebab = {
		menu: pageMenu.items,
		dot: pageMenu.dot,
		stuck: pageMenu.stuck,
		onInvestigateStuck: pageMenu.onInvestigateStuck,
		project: name,
		refreshing: restartBusy,
		status: (
			<SystemStatus
				snapshot={snapshot}
				outdated={outdated}
				offline={offline}
				machine={pageMenu.machine}
			/>
		),
	};
	const banner = !signedOut && (offline || unreachable) && (
		<OfflineBanner reason={reason} />
	);
	return (
		<div className="min-h-dvh">
			{page === "conversations" && open === null ? (
				<TopBarFrame value={{ ...kebab, banner }}>
					<Inbox
						feed={talk}
						drafts={drafts}
						terminals={terminals}
						tasks={snapshot?.tasks ?? []}
						todos={snapshot?.todos ?? []}
						lanes={snapshot?.lanes ?? []}
						boards={snapshot?.boards}
						here={
							snapshot === null
								? null
								: {
										root: snapshot.root,
										repo: snapshot.repo,
										trunk: snapshot.trunk,
										queueError: snapshot.queueError,
									}
						}
						loading={snapshot === null}
						onMenu={menu}
						onOpen={(id) => go("conversations", id)}
					/>
				</TopBarFrame>
			) : page === "conversations" ? (
				<Screen
					// A thread reaches across the right padding, so its scrollbar
					// sits at the screen's edge (`--thread-bleed-end`).
					className="px-1 [--thread-bleed-end:--spacing(1)]"
				>
					{/* Every conversation's way back counts how many others wait. */}
					<TopBarFrame
						value={{
							...kebab,
							banner,
							// An update is for the screens above a conversation.
							dot: undefined,
							stuck: undefined,
							badge: snapshot !== null && (
								<WaitingBadge
									feed={talk}
									tasks={snapshot.tasks}
									todos={snapshot.todos}
									open={open}
								/>
							),
						}}
					>
						{body}
					</TopBarFrame>
				</Screen>
			) : (
				<div
					style={
						(headerHeight !== null
							? { "--phone-header-height": `${headerHeight}px` }
							: undefined) as CSSProperties | undefined
					}
				>
					{/* The page's own bar lands in the middle, as every other's
					    does beside a sidebar. */}
					<header className="sticky top-0 z-30 box-content flex h-(--top-bar-height) items-center gap-1 border-b bg-background/95 px-1 pt-[env(safe-area-inset-top)] backdrop-blur">
						<span className="relative flex shrink-0">
							<BarButton label="Open menu" onClick={menu}>
								<MenuIcon />
							</BarButton>
							{snapshot !== null && (
								<WaitingBadge
									feed={talk}
									tasks={snapshot.tasks}
									todos={snapshot.todos}
									open={null}
								/>
							)}
						</span>
						<ProjectSwitcher
							name={name}
							path={false}
							servers={false}
							className="mx-0 max-w-3/5 shrink"
						/>
						<div
							ref={setSlot}
							className="flex min-w-0 flex-1 items-center gap-1"
						/>
						{/* The shell's own, so it is there while a page still loads. */}
						{available && (
							<BarButton label="New conversation" onClick={() => openNew()}>
								<SquarePenIcon />
							</BarButton>
						)}
					</header>
					<div ref={setBannerSlot} className="contents" />
					{showPageHeader && (
						<div
							ref={setTitleSlot}
							data-page-area={compactBand ? pageArea(page).area : undefined}
							className={
								compactBand
									? "relative flex min-w-0 items-center [&>nav]:w-full"
									: "relative flex min-w-0 items-center empty:hidden [&>nav]:w-full"
							}
						/>
					)}
					<TopBarFrame
						value={{
							...kebab,
							slot,
							bannerSlot,
							banner,
							untitled: true,
							titleSlot: showPageHeader ? titleSlot : null,
							area: showPageHeader ? { page } : undefined,
							dot: kebab.dot,
						}}
					>
						{body}
					</TopBarFrame>
				</div>
			)}
			<Drawer
				open={drawer}
				onOpenChange={setDrawer}
				header={header}
				page={page}
				conversation={open}
				waiting={waiting}
				snapshot={snapshot}
				onGo={go}
				onSettings={onSettings}
			/>
		</div>
	);
}

/**
 * Opens the inbox in place of the board when the address names no page, as
 * the phone's home is its agents, even before they load.
 */
function useHomeIsInbox(
	page: Page,
	go: (page: Page, conversation: null, how: Move) => void,
): void {
	const landed = useRef(false);
	useEffect(() => {
		if (landed.current) {
			return;
		}
		landed.current = true;
		if (page === "todos" && location.hash === "") {
			go("conversations", null, "replace");
		}
	}, [page, go]);
}
