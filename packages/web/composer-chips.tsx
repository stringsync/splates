import type {
	TriggerItem,
	Unstable_DirectiveFormatter,
} from "@assistant-ui/react";
import { useAuiState } from "@assistant-ui/react";
import type { DirectiveChipProps } from "@assistant-ui/react-lexical";
import { DIRECTIVES } from "@splates/server/plans/browser";
import { createContext, type JSX, use } from "react";
import {
	ATTACHMENT_REFERENCE,
	attachmentNumber,
	MEDIA_MARKUP_REFERENCE,
	shelfOf,
} from "./attachment-chips";
import { AttachmentMenu } from "./attachment-menu";
import { DirectiveChip } from "./directives";
import { MediaMarkupChip } from "./media-note-chips";
import {
	NAMING,
	type Named,
	NamedChip,
	NamedContext,
	RecChip,
	reading,
	SignalChip,
	untrailed,
} from "./mentioned";

/**
 * A reference as the agent reads it: `@path` for a file, `#name` for a
 * project or conversation UUID, `/name` for a command, `[Image 2]` or `[File 1]` for an attachment,
 * and an `[SPLATES ...]` directive as itself.
 */
export function serialize(item: TriggerItem): string {
	if (item.type === "attachment" || item.type === "media-markup") {
		return `[${item.id}]`;
	}
	const sign =
		{
			file: "@",
			project: "#",
			conversation: "#",
			rec: "#",
			signal: "#",
			command: "/",
		}[item.type] ?? "";
	return `${sign}${item.id}`;
}
/**
 * An `[SPLATES ...]` directive, a `#` or `@` reference, or an attachment's
 * `[Image 2]` or `[File 1]`, in a line. Built lazily to avoid circular-import
 * TDZ with `./mentioned` and `./attachment-chips`.
 */
let referencesPattern: RegExp | undefined;
function references(): RegExp {
	referencesPattern ??= new RegExp(
		`${DIRECTIVES.source}|${NAMING.source}|${ATTACHMENT_REFERENCE.source}|${MEDIA_MARKUP_REFERENCE.source}`,
		"gu",
	);
	return referencesPattern;
}
/** Project slug syntax for a `#` read before projects arrive. */
const NAME = /^\p{L}[\p{L}\p{N}_-]*$/u;
/**
 * Reads the `[SPLATES ...]` directives, and the `@path` and `#project`
 * references, in a line of the composer's text, set from outside it, as a
 * draft or a prompt is, into chips. A directive or an attachment is always one; a
 * reference
 * that names a path or project of `named` is a chip, and so is any while what it
 * could name is still on its way, for its chip to resolve; one that names
 * nothing, such as `#12`, stays text.
 */
export function chipFormatter(named: Named): Unstable_DirectiveFormatter {
	/** What `called` reads as after `sign`, and what it names, if it is a chip. */
	const chipped = (
		sign: string,
		called: string,
	): { as: string; type: string } | undefined => {
		const conversation = reading(named, sign, called);
		if (conversation?.kind === "conversation") {
			return { as: conversation.as, type: "conversation" };
		}
		if (conversation?.kind === "signal") {
			return { as: conversation.as, type: "signal" };
		}
		if (conversation?.kind === "rec") {
			return { as: conversation.as, type: "rec" };
		}
		const resolving =
			sign === "@" ? named.resolving.paths : named.resolving.projects;
		if (!resolving) {
			const found = reading(named, sign, called);
			return found && { as: found.as, type: found.kind };
		}
		// Told apart once they come: until then, a `#` is a project's.
		const as = untrailed(called);
		return sign === "@"
			? { as, type: "file" }
			: NAME.test(as)
				? { as, type: "project" }
				: undefined;
	};
	return {
		serialize,
		parse: (text) => {
			const segments: Segment[] = [];
			let at = 0;
			for (const found of text.matchAll(references())) {
				const [
					whole,
					before = "",
					sign,
					called = "",
					attachment,
					,
					mediaMarkup,
				] = found;
				if (attachment !== undefined) {
					if (found.index > at) {
						segments.push({ kind: "text", text: text.slice(at, found.index) });
					}
					segments.push({
						kind: "mention",
						type: "attachment",
						id: attachment,
						label: attachment,
					});
					at = found.index + whole.length;
					continue;
				}
				if (mediaMarkup !== undefined) {
					if (found.index > at) {
						segments.push({ kind: "text", text: text.slice(at, found.index) });
					}
					segments.push({
						kind: "mention",
						type: "media-markup",
						id: mediaMarkup,
						label: mediaMarkup,
					});
					at = found.index + whole.length;
					continue;
				}
				const chip =
					sign === undefined
						? { as: whole, type: "directive" }
						: chipped(sign, called);
				if (chip === undefined) {
					continue;
				}
				const { as, type } = chip;
				const start = found.index + before.length;
				if (start > at) {
					segments.push({ kind: "text", text: text.slice(at, start) });
				}
				segments.push({ kind: "mention", type, id: as, label: as });
				at = start + (sign?.length ?? 0) + as.length;
			}
			if (at < text.length || segments.length === 0) {
				segments.push({ kind: "text", text: text.slice(at) });
			}
			return segments;
		},
	};
}
type Segment = ReturnType<Unstable_DirectiveFormatter["parse"]>[number];
/**
 * What each file or directory the composer names is called on its chip, told
 * apart from the others there.
 */
export const FileNames = createContext<ReadonlyMap<string, string>>(new Map());
/**
 * A reference in the composer, drawn as a message draws it: a file or project
 * chip, "Resolving…" while the paths or projects it could name are on their
 * way, and as it was written once they came without it. It sits in a box one
 * line of the composer's text tall, so a chip never makes its line taller.
 */
export function ComposerChip(props: DirectiveChipProps): JSX.Element {
	return (
		<span className="inline-flex h-lh items-center align-top">
			<Chip {...props} />
		</span>
	);
}
function Chip({
	directiveId,
	directiveType,
	label,
}: DirectiveChipProps): JSX.Element {
	const named = use(NamedContext);
	if (directiveType === "directive") {
		return <DirectiveChip directive={directiveId} inline />;
	}
	if (directiveType === "command") {
		return <span className={CHIP}>/{label}</span>;
	}
	if (directiveType === "rec") {
		return <RecChip name={directiveId.replace(/^rec:/, "")} />;
	}
	if (directiveType === "signal") {
		return <SignalChip name={directiveId} />;
	}
	if (directiveType === "attachment") {
		return <AttachedChip name={directiveId} />;
	}
	if (directiveType === "media-markup") {
		return <MediaMarkupChip name={directiveId} />;
	}
	if (directiveType === "conversation") {
		return <NamedChip named={{ conversation: directiveId }} />;
	}
	const file = directiveType === "file";
	if (file ? named.resolving.paths : named.resolving.projects) {
		return (
			<span
				title={serialize({ id: directiveId, type: directiveType, label })}
				className={`${CHIP} text-muted-foreground`}
			>
				Resolving…
			</span>
		);
	}
	const names = use(FileNames);
	const found = reading(named, file ? "@" : "#", directiveId);
	if (found === undefined) {
		return (
			<span>{serialize({ id: directiveId, type: directiveType, label })}</span>
		);
	}
	const { target, kind } = found;
	return (
		<NamedChip
			named={
				kind === "file"
					? { file: target, name: names.get(target) }
					: kind === "project"
						? { project: target }
						: kind === "signal"
							? { signal: target }
							: kind === "rec"
								? { rec: target.replace(/^rec:/, "") }
								: { conversation: target }
			}
		/>
	);
}
/**
 * An attachment's chip; as it was written, once what it names is no longer
 * attached, as after a draft comes back without its attachments.
 */
function AttachedChip({ name }: { name: string }): JSX.Element {
	const placed = attachmentNumber(name);
	const attached = useAuiState(
		(state) =>
			state.composer.attachments.filter(
				(each) => shelfOf(each.type) === placed?.shelf,
			).length,
	);
	if (placed === null || placed.at > attached) {
		return <span>[{name}]</span>;
	}
	return <AttachmentMenu placed={placed} />;
}
const CHIP =
	"inline-flex h-6 items-center gap-1 rounded-md border px-1.5 align-middle font-mono text-xs";
