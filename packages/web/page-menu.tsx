import type { Stuck } from "@splates/server/server";
import type { Snapshot } from "@splates/server/tasks";
import {
	GaugeIcon,
	LogOutIcon,
	RefreshCwIcon,
	SettingsIcon,
} from "lucide-react";
import { type JSX, type ReactNode, useEffect, useState } from "react";
import {
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuShortcut,
} from "#web/components/ui/dropdown-menu.tsx";
import { useShortcutLabel } from "#web/hooks/use-shortcut.ts";
import { type GovernorEnvelope, identity, type MachineStatus } from "./api";
import { useWide } from "./app-nav";
import { CheckpointItem, useCheckpoint } from "./checkpoint";
import { FullscreenItem } from "./fullscreen";
import { MachineStats, useGovernorSummary, useMachine } from "./machine";
import { type Update, update } from "./release";

/**
 * What the page can do as a whole, at the foot of every bar's kebab: who
 * Cloudflare Access signed in, if anyone, and Sign out, and how hard the
 * machine is working; Power, to checkpoint, restart, shut down or any of
 * them together; Fullscreen; Reload, for an app on a home screen, which has
 * no browser's reload button; Settings; and on a phone, whose bar leaves it
 * out, the version running. `dot` marks the kebab, and its
 * Power too, once a restart would update. The machine's reading, asked once
 * here, is for the server's badges too.
 */
export function usePageMenu({
	snapshot,
	outdated,
	offline,
	onSettings,
	onResources,
	onInvestigateStuck,
	// vet-ignore objects-over-callbacks: a hook's argument that wires the menu's settings item to the page
}: {
	snapshot: Snapshot | null;
	/** Why a newer splates has the server refusing, or null. */
	outdated: string | null;
	offline: boolean;
	onSettings: () => void;
	/** Opens the Resources page. */
	onResources?: () => void;
	/** Sends a stuck server checkout to an agent to investigate. */
	onInvestigateStuck?: (stuck: Stuck) => Promise<void>;
}): PageMenu {
	const machine = useMachine();
	const governor = useGovernorSummary();
	const reading =
		machine !== null && governor?.cpu.smoothed != null
			? { ...machine, cpu: governor.cpu.smoothed }
			: machine;
	const email = useSignedIn();
	const dot =
		(snapshot?.release != null || snapshot?.behind != null) &&
		outdated === null &&
		!offline;
	const stuck =
		!dot && outdated === null && !offline ? (snapshot?.stuck ?? null) : null;
	return {
		machine: reading,
		governor,
		dot,
		stuck,
		onInvestigateStuck,
		items: (
			<PageMenuItems
				email={email}
				machine={offline ? null : reading}
				release={dot ? (snapshot?.release ?? null) : null}
				behind={dot ? (snapshot?.behind ?? null) : null}
				onSettings={onSettings}
				onResources={onResources}
			/>
		),
	};
}

/** The page menu, as `usePageMenu` makes it. */
export interface PageMenu {
	/** How hard the machine is working, or null before it has said. */
	machine: MachineStatus | null;
	/** The host governor's summary, or null when unavailable. */
	governor: GovernorEnvelope | null;
	items: ReactNode;
	/** Whether a restart would update splates. */
	dot: boolean;
	/** When the server checkout is behind upstream and no local update is ready. */
	stuck: Stuck | null;
	/** Sends a stuck server checkout to an agent to investigate. */
	onInvestigateStuck?: (stuck: Stuck) => Promise<void>;
}

/** The page menu's items. */
function PageMenuItems({
	email,
	machine,
	release,
	behind,
	onSettings,
	onResources,
	// vet-ignore objects-over-callbacks: a React component's props, which are how React passes events
}: Update & {
	/** Who Cloudflare Access signed in, from `useSignedIn`. */
	email: string | null;
	machine: MachineStatus | null;
	onSettings: () => void;
	onResources?: () => void;
}): JSX.Element {
	const why = update(release, behind);
	const settingsKey = useShortcutLabel("shortcuts.settings");
	const wide = useWide();
	const { version } = useCheckpoint();
	return (
		<>
			{email !== null && (
				<>
					<DropdownMenuGroup>
						<DropdownMenuLabel
							title={`Signed in as ${email}`}
							className="break-all font-normal"
						>
							{email}
						</DropdownMenuLabel>
						<DropdownMenuItem onClick={() => location.assign(SIGN_OUT)}>
							<LogOutIcon />
							Sign out
						</DropdownMenuItem>
					</DropdownMenuGroup>
					<DropdownMenuSeparator />
				</>
			)}
			{machine !== null && (
				<>
					<MachineStats reading={machine} className="px-1.5 py-1" />
					{onResources !== undefined && (
						<DropdownMenuItem onClick={onResources}>
							<GaugeIcon />
							Resources
						</DropdownMenuItem>
					)}
					<DropdownMenuSeparator />
				</>
			)}
			<CheckpointItem update={why} />
			<FullscreenItem />
			<DropdownMenuItem onClick={() => location.reload()}>
				<RefreshCwIcon />
				Reload page
			</DropdownMenuItem>
			<DropdownMenuItem onClick={onSettings}>
				<SettingsIcon />
				Settings
				{settingsKey !== null && (
					<DropdownMenuShortcut aria-hidden>{settingsKey}</DropdownMenuShortcut>
				)}
			</DropdownMenuItem>
			{!wide && version !== null && (
				<>
					<DropdownMenuSeparator />
					<DropdownMenuGroup>
						<DropdownMenuLabel className="font-mono font-normal text-xs">
							splates v{version}
						</DropdownMenuLabel>
					</DropdownMenuGroup>
				</>
			)}
		</>
	);
}

/** Cloudflare Access's own sign-out, which ends the session on any host it guards. */
const SIGN_OUT = "/cdn-cgi/access/logout";

/**
 * Who Cloudflare Access signed in, when the page came through it; null on
 * this machine, where no one signs in.
 */
function useSignedIn(): string | null {
	const [email, setEmail] = useState<string | null>(null);
	useEffect(() => {
		identity().then(setEmail, () => {});
	}, []);
	return email;
}
