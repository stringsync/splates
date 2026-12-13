import type {
	WorkflowRun,
	WorkflowSummary,
} from "@splates/server/workflows/browser";
import { messageOf } from "core/error";
import { type FormEvent, type JSX, useState } from "react";
import { Button } from "#web/components/ui/button.tsx";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#web/components/ui/dialog.tsx";
import {
	Field,
	FieldDescription,
	FieldLabel,
} from "#web/components/ui/field.tsx";
import { Input } from "#web/components/ui/input.tsx";
import { Textarea } from "#web/components/ui/textarea.tsx";
import type { ConversationFeed } from "./conversation-feed";
import { FilterPill, FilterPills } from "./page-tabs";
import {
	DEFAULT_WORKFLOWS_API,
	launchWorkflowRun,
	parseInlineSteps,
	slugifyWorkflowName,
	type WorkflowsApi,
} from "./workflows-format";

interface NewRunDraft {
	mode: "template" | "one-off";
	selectedWorkflow: string;
	title: string;
	description: string;
	group: string;
	stepsText: string;
	busy: boolean;
	error: string | null;
}

/** Dialog for starting a new run from a saved workflow template or a `v0` one-off experiment. */
export function NewWorkflowRunDialog({
	open,
	onOpenChange,
	workflows,
	feed,
	onOpenConversation,
	onCreated,
	api = DEFAULT_WORKFLOWS_API,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	workflows: WorkflowSummary[];
	feed: ConversationFeed | null;
	onOpenConversation: (id: string) => void;
	onCreated: () => void;
	api?: WorkflowsApi;
}): JSX.Element {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>New workflow run</DialogTitle>
					<DialogDescription>
						Start from a saved template or run a v0 one-off experiment.
					</DialogDescription>
				</DialogHeader>
				{open && (
					<NewWorkflowRunForm
						workflows={workflows}
						feed={feed}
						api={api}
						onClose={() => onOpenChange(false)}
						onOpenConversation={onOpenConversation}
						onCreated={onCreated}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function NewWorkflowRunForm({
	workflows,
	feed,
	api,
	onClose,
	onOpenConversation,
	onCreated,
}: {
	workflows: WorkflowSummary[];
	feed: ConversationFeed | null;
	api: WorkflowsApi;
	onClose: () => void;
	onOpenConversation: (id: string) => void;
	onCreated: () => void;
}): JSX.Element {
	const [draft, setDraft] = useState<NewRunDraft>(() => ({
		mode: workflows.length > 0 ? "template" : "one-off",
		selectedWorkflow: workflows[0]?.name ?? "",
		title: "",
		description: "",
		group: "",
		stepsText: "",
		busy: false,
		error: null,
	}));

	const handleSubmit = async (event: FormEvent) => {
		event.preventDefault();
		if (draft.mode === "template") {
			if (!draft.selectedWorkflow) {
				setDraft((prev) => ({
					...prev,
					error: "Choose a workflow template first.",
				}));
				return;
			}
			setDraft((prev) => ({ ...prev, busy: true, error: null }));
			try {
				const { conversationId } = await launchWorkflowRun({
					feed,
					api,
					workflow: draft.selectedWorkflow,
					title: draft.title.trim() || undefined,
				});
				if (conversationId !== null) {
					onOpenConversation(conversationId);
				}
				onClose();
				onCreated();
			} catch (err) {
				setDraft((prev) => ({ ...prev, busy: false, error: messageOf(err) }));
			}
			return;
		}

		const steps = parseInlineSteps(draft.stepsText);
		if (!draft.title.trim()) {
			setDraft((prev) => ({
				...prev,
				error: "Give this one-off run a title.",
			}));
			return;
		}
		if (steps.length === 0) {
			setDraft((prev) => ({
				...prev,
				error: "Add at least one step (one per line).",
			}));
			return;
		}
		setDraft((prev) => ({ ...prev, busy: true, error: null }));
		try {
			const { conversationId } = await launchWorkflowRun({
				feed,
				api,
				title: draft.title.trim(),
				description: draft.description.trim() || undefined,
				group: draft.group.trim() || null,
				steps,
			});
			if (conversationId !== null) {
				onOpenConversation(conversationId);
			}
			onClose();
			onCreated();
		} catch (err) {
			setDraft((prev) => ({ ...prev, busy: false, error: messageOf(err) }));
		}
	};

	return (
		<form onSubmit={handleSubmit} className="flex flex-col gap-4">
			{workflows.length > 0 && (
				<FilterPills label="New run kind">
					<FilterPill
						active={draft.mode === "template"}
						onClick={() => setDraft((prev) => ({ ...prev, mode: "template" }))}
					>
						From template
					</FilterPill>
					<FilterPill
						active={draft.mode === "one-off"}
						onClick={() => setDraft((prev) => ({ ...prev, mode: "one-off" }))}
					>
						One-off (v0)
					</FilterPill>
				</FilterPills>
			)}

			{draft.mode === "template" ? (
				<>
					<Field>
						<FieldLabel htmlFor="workflow-template-select">Workflow</FieldLabel>
						<select
							id="workflow-template-select"
							value={draft.selectedWorkflow}
							onChange={(event) =>
								setDraft((prev) => ({
									...prev,
									selectedWorkflow: event.target.value,
								}))
							}
							className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
						>
							{workflows.map((workflow) => (
								<option key={workflow.name} value={workflow.name}>
									{workflow.name}
									{workflow.latestVersion > 0
										? ` (v${workflow.latestVersion})`
										: ""}
								</option>
							))}
						</select>
					</Field>
					<Field>
						<FieldLabel htmlFor="workflow-run-title">
							Run title (optional)
						</FieldLabel>
						<Input
							id="workflow-run-title"
							placeholder="e.g. Ep 15 · Polyrhythm hook"
							value={draft.title}
							onChange={(event) =>
								setDraft((prev) => ({ ...prev, title: event.target.value }))
							}
						/>
					</Field>
				</>
			) : (
				<>
					<Field>
						<FieldLabel htmlFor="oneoff-title">Title</FieldLabel>
						<Input
							id="oneoff-title"
							placeholder="e.g. Morphing transitions exploration"
							value={draft.title}
							onChange={(event) =>
								setDraft((prev) => ({ ...prev, title: event.target.value }))
							}
						/>
					</Field>
					<Field>
						<FieldLabel htmlFor="oneoff-steps">Steps (one per line)</FieldLabel>
						<Textarea
							id="oneoff-steps"
							rows={4}
							placeholder={
								"1. Draft angle\n2. Record clip (external)\n3. Review cut"
							}
							value={draft.stepsText}
							onChange={(event) =>
								setDraft((prev) => ({ ...prev, stepsText: event.target.value }))
							}
						/>
						<FieldDescription>
							Tag manual pauses with (external), (user), or (loop).
						</FieldDescription>
					</Field>
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
						<Field>
							<FieldLabel htmlFor="oneoff-group">Group (optional)</FieldLabel>
							<Input
								id="oneoff-group"
								placeholder="e.g. encore"
								value={draft.group}
								onChange={(event) =>
									setDraft((prev) => ({ ...prev, group: event.target.value }))
								}
							/>
						</Field>
						<Field>
							<FieldLabel htmlFor="oneoff-description">
								Summary (optional)
							</FieldLabel>
							<Input
								id="oneoff-description"
								placeholder="One-line goal"
								value={draft.description}
								onChange={(event) =>
									setDraft((prev) => ({
										...prev,
										description: event.target.value,
									}))
								}
							/>
						</Field>
					</div>
				</>
			)}

			{draft.error !== null && (
				<p role="alert" className="text-destructive text-xs">
					{draft.error}
				</p>
			)}

			<DialogFooter>
				<Button
					type="button"
					variant="outline"
					onClick={onClose}
					disabled={draft.busy}
				>
					Cancel
				</Button>
				<Button type="submit" disabled={draft.busy}>
					{draft.busy ? "Starting…" : "Start"}
				</Button>
			</DialogFooter>
		</form>
	);
}

interface PromoteDraft {
	name: string;
	description: string;
	group: string;
	busy: boolean;
	error: string | null;
}

/** Dialog that promotes a `v0` one-off run into a checked-in workflow template (`v1`). */
export function PromoteRunDialog({
	run,
	onClose,
	onPromoted,
	api = DEFAULT_WORKFLOWS_API,
}: {
	run: WorkflowRun | null;
	onClose: () => void;
	onPromoted: (workflowName: string) => void;
	api?: WorkflowsApi;
}): JSX.Element {
	return (
		<Dialog
			open={run !== null}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) {
					onClose();
				}
			}}
		>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>Promote to workflow</DialogTitle>
					<DialogDescription>
						Save this v0 experiment as a versioned template under{" "}
						<code>.agents/workflows/</code>.
					</DialogDescription>
				</DialogHeader>
				{run !== null && (
					<PromoteRunForm
						key={run.id}
						run={run}
						api={api}
						onClose={onClose}
						onPromoted={onPromoted}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function PromoteRunForm({
	run,
	api,
	onClose,
	onPromoted,
}: {
	run: WorkflowRun;
	api: WorkflowsApi;
	onClose: () => void;
	onPromoted: (workflowName: string) => void;
}): JSX.Element {
	const [draft, setDraft] = useState<PromoteDraft>(() => ({
		name: slugifyWorkflowName(run.title),
		description: run.description,
		group: run.group ?? "",
		busy: false,
		error: null,
	}));

	const handleSubmit = async (event: FormEvent) => {
		event.preventDefault();
		const trimmed = draft.name.trim();
		if (!trimmed) {
			setDraft((prev) => ({ ...prev, error: "Enter a workflow slug name." }));
			return;
		}
		setDraft((prev) => ({ ...prev, busy: true, error: null }));
		try {
			const result = await api.promoteWorkflowRun(run.id, {
				name: trimmed,
				description: draft.description.trim() || undefined,
				group: draft.group.trim() || null,
			});
			onClose();
			onPromoted(result.template.name);
		} catch (err) {
			setDraft((prev) => ({ ...prev, busy: false, error: messageOf(err) }));
		}
	};

	return (
		<form onSubmit={handleSubmit} className="flex flex-col gap-4">
			<Field>
				<FieldLabel htmlFor="promote-name">Workflow name</FieldLabel>
				<Input
					id="promote-name"
					placeholder="e.g. morphing-transitions"
					value={draft.name}
					onChange={(event) =>
						setDraft((prev) => ({ ...prev, name: event.target.value }))
					}
				/>
			</Field>
			<Field>
				<FieldLabel htmlFor="promote-description">
					Summary (optional)
				</FieldLabel>
				<Input
					id="promote-description"
					placeholder="One-line description"
					value={draft.description}
					onChange={(event) =>
						setDraft((prev) => ({ ...prev, description: event.target.value }))
					}
				/>
			</Field>
			<Field>
				<FieldLabel htmlFor="promote-group">Group (optional)</FieldLabel>
				<Input
					id="promote-group"
					placeholder="e.g. encore"
					value={draft.group}
					onChange={(event) =>
						setDraft((prev) => ({ ...prev, group: event.target.value }))
					}
				/>
			</Field>
			{draft.error !== null && (
				<p role="alert" className="text-destructive text-xs">
					{draft.error}
				</p>
			)}
			<DialogFooter>
				<Button
					type="button"
					variant="outline"
					onClick={onClose}
					disabled={draft.busy}
				>
					Cancel
				</Button>
				<Button type="submit" disabled={draft.busy}>
					{draft.busy ? "Promoting…" : "Promote"}
				</Button>
			</DialogFooter>
		</form>
	);
}
