import { parseFrontmatterFields, splitFrontmatter } from "core/md";
import type {
	ActiveRunView,
	Page,
	PageOptions,
	StepMarker,
	WorkflowCatalogEntry,
	WorkflowStepDiff,
	WorkflowStepSpec,
	WorkflowVersion,
	WorkflowVersionDiff,
} from "./types";

/** Parsed metadata and step outline extracted from a `WORKFLOW.md` document. */
interface ParsedWorkflowMarkdown {
	name: string;
	description: string;
	paths: string[];
	group: string | null;
	steps: WorkflowStepSpec[];
}

const VALID_WORKFLOW_NAME = /^[a-z0-9][a-z0-9._-]*$/;
const DEFAULT_PAGE_LIMIT = 20;
const MAX_PAGE_LIMIT = 100;

/** Returns whether `name` is a valid single-segment workflow slug. */
export function isValidWorkflowName(name: string): boolean {
	return (
		VALID_WORKFLOW_NAME.test(name) &&
		name !== "." &&
		name !== ".." &&
		!name.includes("..")
	);
}

/**
 * Parses a `WORKFLOW.md` document's YAML frontmatter and ordered numbered step
 * list, extracting optional `(external)`, `(user)`, and `(loop)` markers and
 * relative `steps/*.md` links.
 */
export function parseWorkflowMarkdown(
	markdown: string,
	fallbackName: string,
): ParsedWorkflowMarkdown {
	const block = splitFrontmatter(markdown);
	const fields = block === null ? {} : parseFrontmatterFields(block.raw);
	const name = (fields.name ?? "").trim() || fallbackName;
	const description = (fields.description ?? "").trim();
	const groupRaw = (fields.group ?? fields.project ?? "").trim();
	const group = groupRaw === "" ? null : groupRaw;
	const paths = block === null ? [] : parsePathsField(block.raw, fields.paths);
	const body = block === null ? markdown : block.body;
	const steps = parseSteps(body);
	return { name, description, paths, group, steps };
}

/**
 * Computes a step-by-step diff between two workflow versions, classifying each
 * step as `added`, `removed`, `changed`, or `unchanged`.
 */
export function diffWorkflowVersions(
	from: WorkflowVersion,
	to: WorkflowVersion,
): WorkflowVersionDiff {
	const fromById = new Map(from.steps.map((step) => [step.id, step]));
	const toById = new Map(to.steps.map((step) => [step.id, step]));
	const diffs: WorkflowStepDiff[] = [];

	for (const step of to.steps) {
		const previous = fromById.get(step.id);
		if (previous === undefined) {
			diffs.push({
				id: step.id,
				title: step.title,
				status: "added",
				fromIndex: null,
				toIndex: step.index,
				markersChanged: false,
				bodyChanged: false,
			});
			continue;
		}
		const markersChanged =
			previous.markers.join(",") !== step.markers.join(",");
		const bodyChanged =
			previous.body.trim() !== step.body.trim() ||
			previous.title !== step.title;
		diffs.push({
			id: step.id,
			title: step.title,
			status: markersChanged || bodyChanged ? "changed" : "unchanged",
			fromIndex: previous.index,
			toIndex: step.index,
			markersChanged,
			bodyChanged,
		});
	}

	for (const previous of from.steps) {
		if (!toById.has(previous.id)) {
			diffs.push({
				id: previous.id,
				title: previous.title,
				status: "removed",
				fromIndex: previous.index,
				toIndex: null,
				markersChanged: false,
				bodyChanged: false,
			});
		}
	}

	const changedCount = diffs.filter(
		(each) => each.status !== "unchanged",
	).length;
	return {
		workflow: to.workflow,
		fromVersion: from.version,
		toVersion: to.version,
		steps: diffs,
		changedCount,
	};
}

/**
 * Slices `items` using opaque offset cursors and a bounded page size so callers
 * never transfer unbounded workflow history.
 */
export function paginate<T>(
	items: readonly T[],
	opts: PageOptions = {},
): Page<T> {
	const limit = clampLimit(opts.limit);
	const offset = decodeCursor(opts.cursor);
	const slice = items.slice(offset, offset + limit);
	const nextOffset = offset + slice.length;
	const nextCursor =
		nextOffset < items.length ? encodeCursor(nextOffset) : null;
	return {
		items: slice,
		nextCursor,
		total: items.length,
	};
}

/**
 * Formats the compact workflow catalog injected at conversation startup.
 * Returns an empty string when no checked-in workflows exist.
 */
export function formatWorkflowCatalog(
	entries: readonly WorkflowCatalogEntry[],
): string {
	if (entries.length === 0) {
		return "";
	}
	const lines = [
		"Available repo workflows (`.agents/workflows/`):",
		...entries.map((entry) => {
			const desc = entry.description === "" ? "" : `: ${entry.description}`;
			const scope =
				entry.paths.length === 0 ? "" : ` (paths: ${entry.paths.join(", ")})`;
			return `- ${entry.name}${desc}${scope}`;
		}),
		"Use `splates workflow start <name>` to run a template or `splates workflow list` to inspect workflows and prior one-offs.",
	];
	return lines.join("\n");
}

/**
 * Formats stdout for `splates workflow start`, `current`, and `next`: a compact
 * step outline with settled notes followed by the full fresh Markdown body of
 * the active step (or active detour step).
 */
export function formatActiveRunView(view: ActiveRunView): string {
	const { run, activeStep, activeDetour, activeDetourStep, activeBody } = view;
	const versionLabel = run.version === 0 ? "v0 (one-off)" : `v${run.version}`;
	const headerParts = [
		`Workflow run ${run.id}: ${run.title} [${versionLabel}]`,
		`status=${run.status}`,
	];
	if (run.owner !== null) {
		headerParts.push(`owner=${run.owner.id}`);
	}
	if (run.attachment.conversationId !== null) {
		headerParts.push(`conversation=${run.attachment.conversationId}`);
	}
	if (run.attachment.task !== null) {
		headerParts.push(`task=${run.attachment.task}`);
	}
	if (run.attachment.lane !== null) {
		headerParts.push(`lane=${run.attachment.lane}`);
	}

	const lines: string[] = [headerParts.join(" | ")];
	if (run.pauseReason !== null) {
		lines.push(`Paused: ${run.pauseReason}`);
	}

	lines.push("", "Outline:");
	for (const step of run.steps) {
		const box =
			step.status === "done" ? "[x]" : step.status === "active" ? "[>]" : "[ ]";
		const markerText =
			step.markers.length === 0 ? "" : ` (${step.markers.join(", ")})`;
		const loopText =
			step.markers.includes("loop") && step.round > 0
				? ` [round ${step.round}]`
				: "";
		const noteText = step.note ? ` - ${singleLine(step.note)}` : "";
		lines.push(
			`  ${box} ${step.index}. ${step.title}${markerText}${loopText}${noteText}`,
		);
		if (step.rounds.length > 0 && step.status === "active") {
			for (const round of step.rounds) {
				lines.push(`       round ${round.round}: ${singleLine(round.note)}`);
			}
		}
		if (step.linkedTasks.length > 0) {
			const tasks = step.linkedTasks.map((each) => each.task).join(", ");
			lines.push(`       tasks: ${tasks}`);
		}
		for (const detour of step.detours) {
			const detourBadge = detour.status === "done" ? "[x]" : "[>]";
			const outcome = detour.outcome ? ` - ${singleLine(detour.outcome)}` : "";
			lines.push(`       detour ${detourBadge} ${detour.name}${outcome}`);
			if (detour.status === "active") {
				for (const sub of detour.steps) {
					const subBox =
						sub.status === "done"
							? "[x]"
							: sub.status === "active"
								? "[>]"
								: "[ ]";
					const subNote = sub.note ? ` - ${singleLine(sub.note)}` : "";
					lines.push(`         ${subBox} ${sub.index}. ${sub.title}${subNote}`);
				}
			}
		}
	}

	if (activeDetour !== null && activeDetourStep !== null) {
		lines.push(
			"",
			`Active detour (${activeDetour.name}) step ${activeDetourStep.index}/${activeDetour.steps.length}: ${activeDetourStep.title}`,
			"---",
			(activeBody ?? activeDetourStep.body).trim(),
		);
	} else if (activeStep !== null) {
		const roundSuffix =
			activeStep.markers.includes("loop") && activeStep.round > 0
				? ` (round ${activeStep.round})`
				: "";
		lines.push(
			"",
			`Active step ${activeStep.index}/${run.steps.length}: ${activeStep.title}${roundSuffix}`,
			"---",
			(activeBody ?? activeStep.body).trim(),
		);
	} else {
		lines.push("", `Run ${run.id} is ${run.status}.`);
	}

	return lines.join("\n");
}

/** Builds a clean slug from a step title or filename stem. */
export function slugifyStep(text: string, fallbackIndex: number): string {
	const cleaned = text
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return cleaned === "" ? `step-${fallbackIndex}` : cleaned;
}

/** Parses inline or block YAML list values for the frontmatter `paths` field. */
function parsePathsField(raw: string, scalar: string | undefined): string[] {
	const trimmed = (scalar ?? "").trim();
	if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
		return trimmed
			.slice(1, -1)
			.split(",")
			.map((each) => each.trim().replace(/^(["'])(.*)\1$/, "$2"))
			.filter((each) => each !== "");
	}
	if (trimmed !== "") {
		return trimmed
			.split(",")
			.map((each) => each.trim().replace(/^(["'])(.*)\1$/, "$2"))
			.filter((each) => each !== "");
	}
	const lines = raw.split(/\r?\n/);
	const collected: string[] = [];
	let inPaths = false;
	for (const line of lines) {
		if (/^paths:\s*$/.test(line)) {
			inPaths = true;
			continue;
		}
		if (inPaths) {
			const item = line.match(/^\s+-\s+(.+)$/);
			if (item?.[1]) {
				collected.push(item[1].trim().replace(/^(["'])(.*)\1$/, "$2"));
			} else if (line.trim() !== "") {
				inPaths = false;
			}
		}
	}
	return collected;
}

/** Extracts ordered numbered steps and their indented continuation blocks. */
function parseSteps(body: string): WorkflowStepSpec[] {
	const lines = body.split(/\r?\n/);
	const rawSteps: { head: string; continuation: string[] }[] = [];
	let inFence = false;
	let current: { head: string; continuation: string[] } | null = null;

	for (const line of lines) {
		if (/^\s*```/.test(line)) {
			inFence = !inFence;
			if (current !== null) {
				current.continuation.push(line);
			}
			continue;
		}
		if (!inFence) {
			const numbered = line.match(/^\s*\d+\.\s+(.+)$/);
			if (numbered?.[1] !== undefined) {
				if (current !== null) {
					rawSteps.push(current);
				}
				current = { head: numbered[1].trim(), continuation: [] };
				continue;
			}
			if (current !== null) {
				if (/^#{1,6}\s+/.test(line)) {
					rawSteps.push(current);
					current = null;
					continue;
				}
				current.continuation.push(line);
			}
		} else if (current !== null) {
			current.continuation.push(line);
		}
	}
	if (current !== null) {
		rawSteps.push(current);
	}

	const usedIds = new Set<string>();
	return rawSteps.map((raw, i) => {
		const index = i + 1;
		const parsed = parseStepHead(raw.head);
		const continuationText = dedentLines(raw.continuation).trim();
		const inlineParts = [parsed.inlineTrail, continuationText].filter(
			(part) => part !== "",
		);
		const inline = inlineParts.join("\n\n");
		const stem =
			parsed.file !== null
				? (parsed.file.split("/").at(-1)?.replace(/\.md$/i, "") ?? parsed.title)
				: parsed.title;
		const baseId = slugifyStep(stem, index);
		let id = baseId;
		let suffix = 2;
		while (usedIds.has(id)) {
			id = `${baseId}-${suffix}`;
			suffix += 1;
		}
		usedIds.add(id);
		const bodyText =
			inline === "" ? parsed.title : `${parsed.title}\n\n${inline}`;
		return {
			index,
			id,
			title: parsed.title,
			markers: parsed.markers,
			file: parsed.file,
			inline,
			body: bodyText,
		};
	});
}

/** Splits markers, optional relative link, title, and trailing inline note on one numbered line. */
function parseStepHead(head: string): {
	title: string;
	markers: StepMarker[];
	file: string | null;
	inlineTrail: string;
} {
	const markers: StepMarker[] = [];
	const markerSet = new Set<StepMarker>();
	const withoutMarkers = head
		.replace(/\(([^()]+)\)/g, (full, inner: string) => {
			const parts = inner
				.split(/[,\s]+/)
				.map((part) => part.trim().toLowerCase())
				.filter((part) => part !== "");
			if (
				parts.length > 0 &&
				parts.every(
					(part): part is StepMarker =>
						part === "external" || part === "user" || part === "loop",
				)
			) {
				for (const marker of parts) {
					if (!markerSet.has(marker)) {
						markerSet.add(marker);
						markers.push(marker);
					}
				}
				return "";
			}
			return full;
		})
		.replace(/\s{2,}/g, " ")
		.trim();

	const mdLink = withoutMarkers.match(/^\[([^\]]+)\]\(([^)]+)\)(.*)$/);
	if (mdLink?.[1] !== undefined && mdLink[2] !== undefined) {
		const target = mdLink[2].trim();
		const trail = cleanTrail(mdLink[3] ?? "");
		return {
			title: mdLink[1].trim(),
			markers,
			file: normalizeStepPath(target),
			inlineTrail: trail,
		};
	}

	// Support inline description after `: ` or ` - ` on a non-linked step.
	const split = withoutMarkers.match(/^([^:]+?):\s+(.+)$/);
	if (split?.[1] !== undefined && split[2] !== undefined) {
		return {
			title: split[1].trim(),
			markers,
			file: null,
			inlineTrail: split[2].trim(),
		};
	}

	return {
		title: withoutMarkers,
		markers,
		file: null,
		inlineTrail: "",
	};
}

function cleanTrail(trail: string): string {
	return trail
		.trim()
		.replace(/^[:-]\s*/, "")
		.trim();
}

function normalizeStepPath(target: string): string | null {
	const cleaned = target.replace(/^\.\//, "");
	if (
		cleaned === "" ||
		cleaned.startsWith("http://") ||
		cleaned.startsWith("https://")
	) {
		return null;
	}
	return cleaned;
}

function dedentLines(lines: string[]): string {
	const nonEmpty = lines.filter((line) => line.trim() !== "");
	if (nonEmpty.length === 0) {
		return "";
	}
	const minIndent = Math.min(
		...nonEmpty.map((line) => line.match(/^\s*/)?.[0].length ?? 0),
	);
	return lines.map((line) => line.slice(minIndent)).join("\n");
}

function singleLine(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

function clampLimit(limit: number | undefined): number {
	if (limit === undefined || !Number.isFinite(limit)) {
		return DEFAULT_PAGE_LIMIT;
	}
	return Math.max(1, Math.min(MAX_PAGE_LIMIT, Math.floor(limit)));
}

function encodeCursor(offset: number): string {
	return btoa(`o:${offset}`)
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

function decodeCursor(cursor: string | undefined): number {
	if (cursor === undefined || cursor === "") {
		return 0;
	}
	try {
		const padded = cursor.replace(/-/g, "+").replace(/_/g, "/");
		const decoded = atob(padded);
		const match = decoded.match(/^o:(\d+)$/);
		if (match?.[1] !== undefined) {
			const value = Number(match[1]);
			if (Number.isInteger(value) && value >= 0) {
				return value;
			}
		}
	} catch {
		// Fall back to offset 0 for malformed or stale cursors.
	}
	return 0;
}
