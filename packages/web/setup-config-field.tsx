import { useDisposerEffect, useReactive, useResource } from "core/react";
import { createContext, type JSX, useContext } from "react";
import { Alert, AlertDescription } from "#web/components/ui/alert.tsx";
import { Button } from "#web/components/ui/button.tsx";
import { Field, FieldLabel } from "#web/components/ui/field.tsx";
import { DiffFiles } from "./changes";
import {
	ConfigChangeController,
	type ConfigChanges,
	type ConfigField,
} from "./config-change-controller";
import { Markdown } from "./markdown";

export type { ConfigChanges };

/** The page's config changes; null where no agent can be started. */
export const ConfigChangesContext = createContext<ConfigChanges | null>(null);

/** How often a started task's diff is read again. */
const POLL_MS = 3000;

/**
 * A step's change to `splates.config.ts`, in three beats: an agent makes it
 * in a task, the task's diff shows to approve, and once it has landed the
 * field offers to restart `splates server`, which reads the config at start.
 */
export function ConfigChangeField({
	field,
	pollMs = POLL_MS,
}: {
	field: ConfigField;
	/** How often the task's diff is read again. */
	pollMs?: number;
}): JSX.Element {
	const changes = useContext(ConfigChangesContext);
	const controller = useResource(
		() => new ConfigChangeController(field, pollMs),
		[field, pollMs],
	);
	useDisposerEffect(
		(disposer) => disposer.use(controller.start()),
		[controller],
	);
	const { conversation, files, landed, error, restarted, approved } =
		useReactive(
			controller,
			(each) => ({
				conversation: each.conversation,
				files: each.files,
				landed: each.landed,
				error: each.error,
				restarted: each.restarted,
				approved: each.approved,
			}),
			["changed"],
		);
	return (
		<Field>
			<FieldLabel>{field.label}</FieldLabel>
			<p className="text-muted-foreground text-sm">
				<Markdown text={field.change} inline />
			</p>
			{files.length > 0 && <DiffFiles files={files} />}
			<div className="flex flex-wrap items-center gap-3">
				{conversation === undefined && files.length === 0 && !landed && (
					<Button
						type="button"
						variant="outline"
						disabled={changes === null}
						onClick={() => controller.startAgent(changes)}
					>
						Have an agent make this change
					</Button>
				)}
				{files.length > 0 && conversation !== undefined && !approved && (
					<Button type="button" onClick={() => controller.approve(changes)}>
						Approve and merge
					</Button>
				)}
				{conversation !== undefined && !landed && (
					<Button
						type="button"
						variant="link"
						className="h-auto p-0 text-muted-foreground"
						onClick={() => changes?.open(conversation)}
					>
						Open the conversation
					</Button>
				)}
				{landed && !restarted && (
					<Button type="button" onClick={() => controller.restart()}>
						Restart server
					</Button>
				)}
			</div>
			{files.length > 0 && conversation === undefined && (
				<p className="text-muted-foreground text-sm">
					A task holds this change: open its conversation to approve it.
				</p>
			)}
			{landed && (
				<Alert>
					<AlertDescription>
						The change has landed. Restart `splates server` so it reads the
						config, then press Next.
					</AlertDescription>
				</Alert>
			)}
			{restarted && (
				<p role="status" className="text-muted-foreground text-sm">
					Restarting… press Next once the page is back.
				</p>
			)}
			{error !== undefined && (
				<p role="alert" className="text-destructive text-sm">
					{error}
				</p>
			)}
		</Field>
	);
}
