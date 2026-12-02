import type { ConversationState } from "@splates/server/conversations";
import { useDisposerEffect, useReactive, useResource } from "core/react";
import { Duration, SystemTimer, type Timer } from "core/time";
import { CheckIcon, PowerIcon } from "lucide-react";
import {
	createContext,
	type JSX,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
} from "react";
import { DropdownMenuItem } from "#web/components/ui/dropdown-menu.tsx";
import type { AutoRestart } from "./auto-restart";
import { CheckpointController } from "./checkpoint-controller";
import { CheckpointDialog } from "./checkpoint-dialog";
import type { Slide } from "./checkpoint-slide";
import { Refusal } from "./refusal";
import { UpdateDot } from "./release";

/** How a checkpoint stands, and what opens its dialog. */
interface Checkpointing {
	slide: Slide;
	/** What the header says of a run under way; null for nothing. */
	badge: string | null;
	title: string;
	/** Why the projects could not be listed, for a moment. */
	refusal: string | null;
	/** Opens the dialog. */
	open: () => void;
	restart: () => void;
	restartBusy: boolean;
	restartDone: boolean;
	version: string | null;
}

const Checkpointing = createContext<Checkpointing | null>(null);

/** The checkpoint `CheckpointProvider` holds, for a control that opens its dialog. */
export function useCheckpoint(): Checkpointing {
	const found = useContext(Checkpointing);
	if (found === null) {
		throw new Error("useCheckpoint outside a CheckpointProvider");
	}
	return found;
}

/**
 * Holds the page's one checkpoint and Power's dialog: wrap the page in it,
 * and read it through `useCheckpoint` from the controls that open the dialog
 * or say how a restart stands. Pass this project's `conversations`, so a
 * checkpoint hears of their answers at once, and `autoRestart`, whose
 * countdown it shows; `every`, `restartShown` and `reload` are for tests.
 * After a restart's reload, it confirms the restart inline.
 */
export function CheckpointProvider({
	conversations,
	every = EVERY,
	restartShown = RESTART_SHOWN,
	reload = () => location.reload(),
	autoRestart,
	timer = NOTICE_TIMER,
	children,
}: {
	conversations: ConversationState[];
	every?: Duration;
	restartShown?: Duration;
	/** Reloads the page, once a restart asked to is back. */
	reload?: () => void;
	autoRestart: AutoRestart;
	/** What expires the inline restart confirmation. */
	timer?: Timer;
	children: ReactNode;
}): JSX.Element {
	const controller = useResource(
		() =>
			new CheckpointController({
				autoRestart,
				every,
				restartShown,
				reload,
				noticeTimer: timer,
			}),
		[autoRestart, every, restartShown, timer],
	);
	controller.setReload(reload);

	useDisposerEffect(
		(disposer) => disposer.use(controller.start()),
		[controller],
	);

	// A change here is the one the page hears of; others come by asking.
	const here = useMemo(
		() =>
			conversations
				.map((each) => `${each.id}:${each.status}:${each.checkpoint}`)
				.join(),
		[conversations],
	);
	useEffect(() => {
		void here;
		void controller.load();
	}, [controller, here]);

	const state = useReactive(controller, (each) => each.snapshot(), ["changed"]);
	const open = useCallback(() => controller.openDialog(), [controller]);
	const restart = useCallback(() => controller.restart(), [controller]);
	const onChange = useCallback(() => controller.load(), [controller]);

	const value = useMemo(
		() => ({
			slide: state.slide,
			badge: state.badge,
			title: state.title,
			refusal: state.refusal,
			open,
			restart,
			restartBusy: state.restartBusy,
			restartDone: state.restartDone,
			version: state.version,
		}),
		[
			state.slide,
			state.badge,
			state.title,
			state.refusal,
			open,
			restart,
			state.restartBusy,
			state.restartDone,
			state.version,
		],
	);

	return (
		<Checkpointing.Provider value={value}>
			{children}
			<CheckpointDialog
				open={state.dialogOpen}
				checkpoint={state.checkpoint}
				onCheckpoint={(next) => controller.setCheckpoint(next)}
				onClose={() => controller.closeDialog()}
				onRestart={(shutdown = false) => controller.beginRestart(shutdown)}
				projects={state.projects}
				slide={state.slide}
				restarting={state.restarting}
				run={state.run}
				title={state.title}
				restarted={state.restarted}
				from={state.from}
				onto={state.onto}
				current={state.current}
				restartable={state.restartable}
				held={state.held}
				updating={state.updating}
				countdown={state.countdown}
				onCancel={() => controller.cancelAutoRestart()}
				onRestartNow={() => controller.restartNow()}
				onChange={onChange}
			/>
		</Checkpointing.Provider>
	);
}

/**
 * The title menu's Power, opening the dialog, saying
 * how the checkpoint stands, and dotted, titled with `update`, when a
 * restart would update.
 */
export function CheckpointItem({
	update,
}: {
	update: string | null;
}): JSX.Element {
	const { slide, title, open } = useCheckpoint();
	const restartToUpdate = slide === "pick" && update !== null;
	return (
		<DropdownMenuItem
			title={update ?? undefined}
			aria-label={restartToUpdate ? "Power: restart to update" : undefined}
			onClick={() => open()}
		>
			{slide === "going" ||
			slide === "restarting" ||
			slide === "resuming" ||
			slide === "shuttingDown" ? (
				<PowerIcon className="opacity-60" />
			) : slide === "pick" || slide === "counting" ? (
				<span className="relative flex">
					<PowerIcon />
					{update !== null && <UpdateDot ring="ring-popover" />}
				</span>
			) : (
				<CheckIcon className="text-success" />
			)}
			{title}
		</DropdownMenuItem>
	);
}

/**
 * The header's word on a restart under way, as plain text in the path's
 * place, opening Power; nothing otherwise.
 */
export function PowerBadge(): JSX.Element | null {
	const { badge, open } = useCheckpoint();
	if (badge === null) {
		return null;
	}
	return (
		<button
			type="button"
			title="Open Power"
			onClick={() => open()}
			className="flex min-w-0 items-center gap-1.5 self-start text-muted-foreground text-xs hover:underline"
		>
			<span className="truncate">{badge}</span>
		</button>
	);
}

/**
 * Why the projects could not be listed for a checkpoint, for a moment, under
 * the title, since the menu that asked has closed.
 */
export function CheckpointRefusal({
	className,
}: {
	className?: string;
}): JSX.Element {
	const { refusal } = useCheckpoint();
	return <Refusal refusal={refusal} className={className} />;
}

const NOTICE_TIMER = new SystemTimer();

/**
 * How long the Restart slide shows at least, so a restart quicker than the
 * page can see is still seen.
 */
const RESTART_SHOWN = Duration.secs(3);

/** How often the projects are asked for while a checkpoint is under way. */
const EVERY = Duration.secs(1);
