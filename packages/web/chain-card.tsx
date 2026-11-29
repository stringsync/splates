import {
	CHAIN_VISIBLE_DEPTH,
	type ChainNode,
	type ChainRow,
	type ChainView,
	chainRows,
	tokensShort,
} from "@splates/server/queue/browser";
import { ChevronRightIcon } from "lucide-react";
import {
	createContext,
	type JSX,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "#web/components/ui/dialog.tsx";
import { cn } from "#web/lib/utils.ts";
import { readAgentChain } from "./api";
import { arriveAtQueued } from "./arrivals";
import {
	BranchInHandoffCard,
	CHAIN_DOT,
	CHAIN_SAID,
	displayAgent,
	parentFinishMeta,
} from "./auto-queued-rail";
import { queuedAddress } from "./conversation-address";
import { useNow } from "./hooks/use-now";

/** How often a conversation in a chain asks the server for the chain again. */
const REFRESH_MS = 15_000;

/**
 * The chain `conversation` belongs to, kept fresh, or null when it is in none
 * (or the server has not said yet, or `conversation` is null).
 */
export function useChain(conversation: string | null): ChainView | null {
	const [chain, setChain] = useState<ChainView | null>(null);
	const load = useCallback(() => {
		if (conversation === null) {
			return Promise.resolve();
		}
		return readAgentChain(conversation).then(
			(next) => setChain(next),
			() => {},
		);
	}, [conversation]);
	useEffect(() => {
		if (conversation === null) {
			setChain(null);
			return;
		}
		void load();
		const timer = setInterval(() => void load(), REFRESH_MS);
		return () => clearInterval(timer);
	}, [conversation, load]);
	return chain;
}

interface ChainState {
	conversation: string;
	chain: ChainView | null;
	arrivedTask: number | null;
	onOpen: (address: string) => void;
	openTree: () => void;
}

const ChainContext = createContext<ChainState | null>(null);

/**
 * For an inline list of the queued tasks `ids`: whether the thread just
 * arrived at one of them, which task id arrived, the chain's total size, and
 * what opens the chain's tree, null outside a chain.
 */
export function useQueuedTree(ids: readonly number[]): {
	arrived: boolean;
	arrivedTask: number | null;
	chainSize: number | null;
	openTree: (() => void) | null;
} {
	const shared = useContext(ChainContext);
	const arrivedTask =
		shared !== null &&
		shared.arrivedTask !== null &&
		ids.includes(shared.arrivedTask)
			? shared.arrivedTask
			: null;
	return {
		arrived: arrivedTask !== null,
		arrivedTask,
		chainSize: shared?.chain != null ? shared.chain.nodes.length + 1 : null,
		openTree: shared?.chain != null ? shared.openTree : null,
	};
}

/**
 * Shares a conversation's task chain and its tree dialog between the top
 * `ChainBanner` and any inline queued rails in the thread.
 */
export function ChainProvider({
	conversation,
	active = true,
	arrivedTask = null,
	onOpen,
	children,
}: {
	conversation: string;
	active?: boolean;
	arrivedTask?: number | null;
	onOpen: (address: string) => void;
	children: ReactNode;
}): JSX.Element {
	const chain = useChain(active ? conversation : null);
	const [open, setOpen] = useState(false);
	const openTree = useCallback(() => setOpen(true), []);
	const value = useMemo<ChainState>(
		() => ({ conversation, chain, arrivedTask, onOpen, openTree }),
		[conversation, chain, arrivedTask, onOpen, openTree],
	);
	return (
		<ChainContext value={value}>
			{children}
			{chain !== null && (
				<ChainDialog
					open={open}
					onOpenChange={setOpen}
					chain={chain}
					current={conversation}
					onOpen={onOpen}
				/>
			)}
		</ChainContext>
	);
}

export function ChainDialog({
	open,
	onOpenChange,
	chain,
	current,
	onOpen,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	chain: ChainView;
	current: string;
	onOpen: (address: string) => void;
}): JSX.Element {
	// Focus lands on the dialog, not its first row, which is no pick.
	const dialog = useRef<HTMLDivElement>(null);
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				ref={dialog}
				initialFocus={dialog}
				className="max-h-[85%] grid-cols-1 gap-0 overflow-y-auto p-0 sm:max-w-md"
			>
				<ChainTree
					chain={chain}
					current={current}
					onOpen={(address) => {
						onOpenChange(false);
						onOpen(address);
					}}
				/>
			</DialogContent>
		</Dialog>
	);
}

/** Where a chain task opens: its conversation, or its queued page while it waits. */
export function addressOf(node: ChainNode): string {
	return node.conversation ?? queuedAddress(node.id);
}

/**
 * The branch-in handoff card atop an auto-queued conversation, connecting it
 * visually to its parent conversation, showing why it was queued and any
 * sibling tasks, and opening the chain tree dialog. Nothing on a root
 * conversation (whose inline branch-out rail carries the chain link) or one in
 * no chain.
 */
export function ChainBanner({
	conversation,
	onOpen,
}: {
	conversation: string;
	onOpen: (address: string) => void;
}): JSX.Element | null {
	const shared = useContext(ChainContext);
	const usesShared = shared !== null && shared.conversation === conversation;
	const ownChain = useChain(usesShared ? null : conversation);
	const chain = usesShared ? shared.chain : ownChain;
	const [open, setOpen] = useState(false);
	const now = useNow(chain !== null);
	if (chain === null) {
		return null;
	}
	const known = new Set(chain.nodes.map((node) => node.id));
	const parentOf = (node: ChainNode) =>
		node.parent !== null && known.has(node.parent) ? node.parent : null;
	const self = chain.nodes.find((node) => node.conversation === conversation);
	if (self === undefined) {
		return null;
	}
	const parentKey = parentOf(self);
	const by =
		parentKey === null
			? undefined
			: chain.nodes.find((node) => node.id === parentKey);
	const parentTitle =
		by === undefined ? chain.root.title : `#${by.id} ${by.title}`;
	const parentConversation =
		self.parentConversation ?? by?.conversation ?? chain.root.conversation;
	const parentMeta =
		by === undefined
			? parentFinishMeta(chain.root.ended, chain.root.endedAt, now)
			: by.status === "merged" || by.status === "removed"
				? parentFinishMeta(by.status, by.endedAt, now)
				: null;
	const siblings = chain.nodes.filter(
		(node) => node.id !== self.id && parentOf(node) === parentKey,
	);
	const openParent =
		parentConversation === ""
			? null
			: () => {
					arriveAtQueued(parentConversation, self.id);
					onOpen(parentConversation);
				};
	const openTree = () => (usesShared ? shared.openTree() : setOpen(true));
	return (
		<div role="status" aria-label="task chain" className="md:mx-2">
			<BranchInHandoffCard
				taskId={self.id}
				parentTitle={parentTitle}
				parentMeta={parentMeta}
				agentLabel={displayAgent(self.queuedByAgent)}
				why={self.why}
				siblings={siblings}
				chainCount={chain.nodes.length + 1}
				onOpenParent={openParent}
				onOpenChain={openTree}
				onOpenSibling={(sibling) => onOpen(addressOf(sibling))}
			/>
			{!usesShared && (
				<ChainDialog
					open={open}
					onOpenChange={setOpen}
					chain={chain}
					current={conversation}
					onOpen={onOpen}
				/>
			)}
		</div>
	);
}

const DOT = CHAIN_DOT;
const SAID = CHAIN_SAID;

function share(chain: ChainView): number {
	return chain.budget > 0 ? Math.min(1, chain.spent / chain.budget) : 1;
}

/** The dialog's body: the chain's budget bar and its whole tree. */
function ChainTree({
	chain,
	current,
	onOpen,
}: {
	chain: ChainView;
	/** The conversation showing it, whose row says "you". */
	current: string;
	onOpen: (address: string) => void;
}): JSX.Element {
	const rows = chainRows(chain.nodes);
	const out = share(chain) >= 1;
	const self = chain.nodes.find((node) => node.conversation === current);
	const openAddress = (targetConversation: string | null, address: string) => {
		if (self !== undefined && targetConversation !== null) {
			arriveAtQueued(targetConversation, self.id);
		}
		onOpen(address);
	};
	return (
		<div className="flex flex-col text-sm">
			<div className="flex flex-col gap-1 px-5 pt-5 pb-3">
				<DialogTitle>Connected conversations</DialogTitle>
				<DialogDescription>
					{chain.nodes.length + 1} conversations · click one to open it
				</DialogDescription>
			</div>
			<div className="flex flex-col gap-1.5 px-5 pb-3">
				<div className="flex items-baseline justify-between text-muted-foreground text-xs">
					<span>
						<strong className="font-semibold text-foreground">
							{tokensShort(chain.spent)}
						</strong>{" "}
						of {tokensShort(chain.budget)} tokens
					</span>
					<span>
						{tokensShort(Math.max(0, chain.budget - chain.spent))} left
					</span>
				</div>
				<div
					role="progressbar"
					aria-label="chain budget"
					aria-valuemin={0}
					aria-valuemax={chain.budget}
					aria-valuenow={chain.spent}
					className="h-1.5 overflow-hidden rounded-full bg-muted"
				>
					<div
						className={cn("h-full", out ? "bg-destructive" : "bg-foreground")}
						style={{ width: `${share(chain) * 100}%` }}
					/>
				</div>
			</div>
			<ul className="flex flex-col gap-px px-3 pb-4">
				<li>
					<TreeButton
						depth={0}
						current={chain.root.conversation === current}
						onClick={() =>
							openAddress(chain.root.conversation, chain.root.conversation)
						}
					>
						<span className="size-2 shrink-0 rounded-full bg-foreground" />
						<span className="min-w-0 flex-1 truncate">{chain.root.title}</span>
						{chain.root.conversation === current && (
							<span className="text-muted-foreground text-xs">you</span>
						)}
					</TreeButton>
				</li>
				{rows.map((row) => (
					<ChainRowView
						key={row.kind === "task" ? row.node.id : `more-${row.under}`}
						row={row}
						current={current}
						onOpen={openAddress}
					/>
				))}
			</ul>
		</div>
	);
}

function TreeButton({
	depth,
	current,
	onClick,
	children,
}: {
	depth: number;
	current: boolean;
	onClick: () => void;
	children: ReactNode;
}): JSX.Element {
	return (
		<button
			type="button"
			onClick={onClick}
			style={{ paddingLeft: `${depth * 1.25 + 0.5}rem` }}
			className={cn(
				"flex min-h-9 w-full items-center gap-2.5 rounded-md py-1.5 pr-2 text-left hover:bg-accent",
				current && "bg-accent",
			)}
		>
			{children}
		</button>
	);
}

function ChainRowView({
	row,
	current,
	onOpen,
}: {
	row: ChainRow;
	current: string;
	onOpen: (targetConversation: string | null, address: string) => void;
}): JSX.Element {
	if (row.kind === "more") {
		return (
			<li
				className="flex items-center gap-1 py-1 text-muted-foreground text-xs"
				style={{ paddingLeft: `${(CHAIN_VISIBLE_DEPTH - 1) * 1.25 + 1.4}rem` }}
			>
				<ChevronRightIcon className="size-3" />
				{row.count} more under #{row.under}
			</li>
		);
	}
	const { node } = row;
	const you = node.conversation !== null && node.conversation === current;
	return (
		<li>
			<TreeButton
				depth={row.depth}
				current={you}
				onClick={() => onOpen(node.conversation, addressOf(node))}
			>
				<span
					className={cn("size-2 shrink-0 rounded-full", DOT[node.status])}
				/>
				<span className="min-w-0 flex-1 truncate">
					#{node.id} {node.title}
				</span>
				<span className="shrink-0 text-muted-foreground text-xs">
					{you ? "you" : SAID[node.status]}
				</span>
			</TreeButton>
		</li>
	);
}
