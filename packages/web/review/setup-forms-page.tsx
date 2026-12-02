import type { AreaProgress, StepProgress } from "@splates/server/setup";
import { Duration, SystemTimer } from "core/time";
import { type JSX, useState } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "../components/ui/button";
import { Field, FieldLabel } from "../components/ui/field";
import { Input } from "../components/ui/input";
import {
	NativeSelect,
	NativeSelectOption,
} from "../components/ui/native-select";
import {
	CredField,
	JourneyDone,
	type NextState,
	StepForm,
} from "../setup-form";
import { SetupIndex } from "../setup-index";
import { UndoDialog } from "../setup-undo";

const systemTimer = new SystemTimer();

/** An area with `done` of `steps` steps done, for the index. */
function area(id: string, title: string, done: number, steps: number) {
	return {
		id,
		title,
		done,
		skipped: 0,
		left: steps - done,
		undoable: done > 0,
		steps: Array.from({ length: steps }, () => ({})),
	} as unknown as AreaProgress;
}
const AREAS = [
	area("claude", "Claude", 2, 2),
	area("codex", "Codex", 0, 2),
	area("remote-access", "Remote access", 1, 3),
	area("dictation", "Dictation", 1, 1),
];
const leave = () => {};
const agent = () => {};

/** Each screen the design shows, by its `?screen=` name. */
const SCREENS: Record<string, () => JSX.Element> = {
	index: () => <SetupIndex areas={AREAS} onSelect={leave} onUndo={leave} />,
	cred: () => (
		<Form
			title="Paste your Kimi API key"
			why="splates keeps it, and hands Kimi its own copy."
			at={2}
			of={4}
		>
			<CredField
				name="KIMI_API_KEY"
				label="API key"
				help={
					<>
						Make one under API keys in the{" "}
						<a href="https://platform.kimi.ai">Kimi Console</a>.
					</>
				}
			/>
		</Form>
	),
	select: () => (
		<Form
			title="Choose models"
			why="The main model does the work; the small one names and sums up."
			at={3}
			of={4}
		>
			<Field>
				<FieldLabel htmlFor="main">Main model</FieldLabel>
				<NativeSelect id="main" defaultValue="kimi">
					<NativeSelectOption value="kimi">Kimi K2.6</NativeSelectOption>
					<NativeSelectOption value="glm">GLM-5.1</NativeSelectOption>
				</NativeSelect>
			</Field>
			<Field>
				<FieldLabel htmlFor="small">Small model</FieldLabel>
				<NativeSelect id="small" defaultValue="minimax">
					<NativeSelectOption value="minimax">MiniMax M2.7</NativeSelectOption>
				</NativeSelect>
			</Field>
		</Form>
	),
	text: () => (
		<Form
			title="Where should splates live?"
			why="A host on your Cloudflare zone, and who may sign in to it."
			at={2}
			of={3}
		>
			<Field>
				<FieldLabel htmlFor="host">Host</FieldLabel>
				<Input id="host" placeholder="splates.example.com" />
			</Field>
			<Field>
				<FieldLabel htmlFor="emails">Emails that may sign in</FieldLabel>
				<Input id="emails" placeholder="you@example.com" />
			</Field>
		</Form>
	),
	working: () => (
		<Form
			title="Install Codex"
			why="splates runs Codex from your PATH."
			at={1}
			of={4}
			next={{ kind: "working", doing: "Installing Codex with npm…" }}
		/>
	),
	failed: () => (
		<Form
			title="Install Claude Code and sign in"
			why={
				<>
					Run <code>npm i -g @anthropic-ai/claude-code</code>, then{" "}
					<code>claude</code> once to sign in.
				</>
			}
			at={1}
			of={2}
			next={{
				kind: "failed",
				problem: "Claude Code is installed but not signed in.",
			}}
		/>
	),
	done: () => (
		<JourneyDone title="Codex" steps={DONE_STEPS} onLeave={leave}>
			<Button>Start a Codex conversation</Button>
		</JourneyDone>
	),
	// The dev server answers each area's plan from its fixtures.
	undo: () => <UndoScreen area="dictation" />,
	"undo-refused": () => <UndoScreen area="remote-access" />,
};

const DONE_STEPS = [
	{
		id: "install",
		title: "Installed the Codex CLI",
		status: "done",
		found: null,
	},
	{
		id: "signin",
		title: "Signed in",
		status: "done",
		found: "as you@example.com",
	},
] as unknown as StepProgress[];

/** The index with the undo dialog open on `area`, reopened by its row's Undo. */
function UndoScreen({ area }: { area: string }): JSX.Element {
	const [open, setOpen] = useState<string | null>(area);
	return (
		<>
			<SetupIndex areas={AREAS} onSelect={leave} onUndo={setOpen} />
			<UndoDialog area={open} onClose={() => setOpen(null)} />
		</>
	);
}

function Form({
	next: start = { kind: "ready" },
	...props
}: {
	title: string;
	why: JSX.Element | string;
	at: number;
	of: number;
	next?: NextState;
	children?: JSX.Element | JSX.Element[];
}): JSX.Element {
	// Next works for a second, then passes, so the screens can be clicked through.
	const [next, setNext] = useState<NextState>(start);
	return (
		<StepForm
			{...props}
			next={next}
			onNext={() => {
				setNext({ kind: "working" });
				systemTimer.setTimeout(
					() => setNext({ kind: "ready" }),
					Duration.secs(1),
				);
			}}
			onAgent={agent}
			undo="Codex"
			onUndo={leave}
		/>
	);
}

const screen = new URLSearchParams(location.search).get("screen") ?? "index";
const root = document.getElementById("root");
if (root) {
	createRoot(root).render(
		<main style={{ padding: "2rem 1rem" }}>
			{(SCREENS[screen] ?? SCREENS.index)?.()}
		</main>,
	);
}
