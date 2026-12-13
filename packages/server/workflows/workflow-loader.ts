import { createHash } from "node:crypto";
import { isAbsolute, normalize } from "node:path";
import type { Fs } from "core/system";
import { fail } from "../exit";
import { isValidWorkflowName, parseWorkflowMarkdown } from "./parse";
import {
	WORKFLOW_FILE,
	WORKFLOWS_DIR,
	type WorkflowCatalogEntry,
	type WorkflowRunStep,
	type WorkflowStepSpec,
	type WorkflowTemplate,
} from "./types";

/**
 * Discovers, loads, hashes, and writes checked-in `.agents/workflows/<name>/`
 * templates using the injected `Fs` seam.
 */
export class WorkflowLoader {
	constructor(
		private readonly deps: {
			fs: Fs;
			root: string;
		},
	) {}

	/** Absolute path to `.agents/workflows` in this repository. */
	get dir(): string {
		return `${this.deps.root}/${WORKFLOWS_DIR}`;
	}

	/** Discovers every valid workflow directory under `.agents/workflows/`, sorted by name. */
	async discover(): Promise<WorkflowTemplate[]> {
		const entries = await this.deps.fs.readdir(this.dir).catch(() => []);
		const templates: WorkflowTemplate[] = [];
		for (const entry of [...entries].sort()) {
			if (!isValidWorkflowName(entry)) {
				continue;
			}
			const loaded = await this.load(entry);
			if (loaded !== null) {
				templates.push(loaded);
			}
		}
		return templates;
	}

	/** Returns the compact catalog entries (`name`, `description`, `paths`, `group`) for startup prompts. */
	async catalog(): Promise<WorkflowCatalogEntry[]> {
		const templates = await this.discover();
		return templates.map(({ name, description, paths, group }) => ({
			name,
			description,
			paths,
			group,
		}));
	}

	/** Loads a single workflow template by directory name, or returns null when absent. */
	async load(name: string): Promise<WorkflowTemplate | null> {
		if (!isValidWorkflowName(name)) {
			return null;
		}
		const dir = `${this.dir}/${name}`;
		const workflowFile = `${dir}/${WORKFLOW_FILE}`;
		const raw = await this.deps.fs.read(workflowFile).catch(() => null);
		if (raw === null) {
			return null;
		}
		const parsed = parseWorkflowMarkdown(raw, name);
		const steps: WorkflowStepSpec[] = [];
		const extraFiles = new Map<string, Uint8Array>();

		for (const step of parsed.steps) {
			if (step.file === null) {
				steps.push(step);
				continue;
			}
			const safePath = resolveInside(dir, step.file);
			const content = await this.deps.fs.read(safePath).catch(() => null);
			if (content !== null) {
				extraFiles.set(step.file, Buffer.from(content, "utf8"));
				steps.push({ ...step, body: content });
			} else {
				steps.push(step);
			}
		}

		// Also include any unlinked step markdown files in the content hash so edits version cleanly.
		const stepFiles = await this.listFilesRecursive(`${dir}/steps`, "steps");
		for (const rel of stepFiles) {
			if (!extraFiles.has(rel)) {
				const bytes = await this.deps.fs
					.readBytes(`${dir}/${rel}`)
					.catch(() => null);
				if (bytes !== null) {
					extraFiles.set(rel, bytes);
				}
			}
		}

		const scripts = await this.listFilesRecursive(`${dir}/scripts`, "scripts");
		const assets = await this.listFilesRecursive(`${dir}/assets`, "assets");
		for (const rel of [...scripts, ...assets]) {
			const bytes = await this.deps.fs
				.readBytes(`${dir}/${rel}`)
				.catch(() => null);
			if (bytes !== null) {
				extraFiles.set(rel, bytes);
			}
		}

		const hash = computeTemplateHash(raw, extraFiles);
		return {
			name,
			description: parsed.description,
			paths: parsed.paths,
			group: parsed.group,
			dir,
			workflowFile,
			steps,
			scripts,
			assets,
			hash,
		};
	}

	/**
	 * Reads the latest on-disk Markdown body for `step` of template `workflowName`
	 * so agents re-read fresh instructions even after earlier reads or compaction.
	 * Falls back to `step.body` when the file is missing on disk.
	 */
	async readFreshStepBody(
		workflowName: string,
		step: WorkflowRunStep,
	): Promise<string> {
		if (!isValidWorkflowName(workflowName)) {
			return step.body;
		}
		const dir = `${this.dir}/${workflowName}`;
		if (step.file !== null) {
			try {
				const safePath = resolveInside(dir, step.file);
				const content = await this.deps.fs.read(safePath).catch(() => null);
				if (content !== null) {
					return content;
				}
			} catch {
				return step.body;
			}
		}
		const loaded = await this.load(workflowName);
		const matched = loaded?.steps.find(
			(each) => each.id === step.id || each.index === step.index,
		);
		return matched?.body ?? step.body;
	}

	/**
	 * Materializes a promoted workflow into `.agents/workflows/<name>/`, writing
	 * `WORKFLOW.md` and `steps/<id>.md` files for steps with detailed bodies.
	 */
	async writeTemplate(
		name: string,
		spec: PromoteTemplateSpec,
		opts: WriteTemplateOptions = {},
	): Promise<WorkflowTemplate> {
		if (!isValidWorkflowName(name)) {
			fail(
				"usage",
				`invalid workflow name '${name}': use lowercase letters, digits, dashes, dots, or underscores`,
				{ workflow: name },
			);
		}
		const dir = `${this.dir}/${name}`;
		const workflowFile = `${dir}/${WORKFLOW_FILE}`;
		if (!opts.overwrite && (await this.deps.fs.exists(workflowFile))) {
			fail(
				"conflict",
				`workflow '${name}' already exists at ${WORKFLOWS_DIR}/${name}/${WORKFLOW_FILE}`,
				{ workflow: name },
			);
		}
		await this.deps.fs.mkdir(dir, { recursive: true });

		const frontmatter: string[] = [
			"---",
			`name: ${name}`,
			`description: ${yamlScalar(spec.description || `Promoted workflow ${name}`)}`,
		];
		if (spec.group !== undefined && spec.group !== null && spec.group !== "") {
			frontmatter.push(`group: ${yamlScalar(spec.group)}`);
		}
		if (spec.paths !== undefined && spec.paths.length > 0) {
			frontmatter.push("paths:");
			for (const path of spec.paths) {
				frontmatter.push(`  - ${yamlScalar(path)}`);
			}
		}
		frontmatter.push("---", "");

		const stepLines: string[] = [];
		let needsStepsDir = false;
		const stepWrites: { path: string; content: string }[] = [];

		for (const [idx, step] of spec.steps.entries()) {
			const markerText =
				step.markers.length === 0
					? ""
					: ` ${step.markers.map((marker) => `(${marker})`).join(" ")}`;
			const trimmedBody = step.body.trim();
			const hasDetailedBody =
				trimmedBody !== "" &&
				trimmedBody !== step.title &&
				trimmedBody.includes("\n");
			if (hasDetailedBody) {
				needsStepsDir = true;
				const rel = `steps/${step.id}.md`;
				stepWrites.push({
					path: `${dir}/${rel}`,
					content: `${trimmedBody}\n`,
				});
				stepLines.push(`${idx + 1}. [${step.title}](${rel})${markerText}`);
			} else if (trimmedBody !== "" && trimmedBody !== step.title) {
				stepLines.push(
					`${idx + 1}. ${step.title}${markerText}: ${trimmedBody}`,
				);
			} else {
				stepLines.push(`${idx + 1}. ${step.title}${markerText}`);
			}
		}

		if (needsStepsDir) {
			await this.deps.fs.mkdir(`${dir}/steps`, { recursive: true });
			for (const file of stepWrites) {
				await this.deps.fs.write(file.path, file.content);
			}
		}

		const markdown = `${frontmatter.join("\n")}${stepLines.join("\n")}\n`;
		await this.deps.fs.write(workflowFile, markdown);

		const loaded = await this.load(name);
		if (loaded === null) {
			fail("usage", `failed to reload promoted workflow '${name}'`, {
				workflow: name,
			});
		}
		return loaded;
	}

	private async listFilesRecursive(
		dir: string,
		prefix: string,
	): Promise<string[]> {
		const entries = await this.deps.fs.readdir(dir).catch(() => []);
		const found: string[] = [];
		for (const entry of [...entries].sort()) {
			if (entry.startsWith(".")) {
				continue;
			}
			const full = `${dir}/${entry}`;
			const rel = `${prefix}/${entry}`;
			const stat = await this.deps.fs.stat(full).catch(() => null);
			if (stat === null) {
				continue;
			}
			if (stat.isDirectory()) {
				found.push(...(await this.listFilesRecursive(full, rel)));
			} else {
				found.push(rel);
			}
		}
		return found;
	}
}

/** Resolves `relative` strictly inside `baseDir`, rejecting path traversal. */
function resolveInside(baseDir: string, relative: string): string {
	if (isAbsolute(relative)) {
		fail("usage", `workflow step link must be relative: ${relative}`);
	}
	const clean = normalize(relative).replace(/\\/g, "/");
	if (clean === ".." || clean.startsWith("../") || clean.includes("/../")) {
		fail(
			"usage",
			`workflow step link cannot escape its directory: ${relative}`,
		);
	}
	return `${baseDir}/${clean}`;
}

/** Hashes `WORKFLOW.md` plus all discovered step, script, and asset contents in sorted order. */
function computeTemplateHash(
	workflowMarkdown: string,
	files: Map<string, Uint8Array>,
): string {
	const hash = createHash("sha256");
	hash.update("WORKFLOW.md\0");
	hash.update(workflowMarkdown);
	hash.update("\0");
	for (const rel of [...files.keys()].sort()) {
		hash.update(rel);
		hash.update("\0");
		const bytes = files.get(rel);
		if (bytes !== undefined) {
			hash.update(bytes);
		}
		hash.update("\0");
	}
	return hash.digest("hex");
}

function yamlScalar(value: string): string {
	const single = value.replace(/\s+/g, " ").trim();
	if (/[:#[\]{}&*!|>'"%@`]/.test(single) || single === "") {
		return JSON.stringify(single);
	}
	return single;
}

interface PromoteTemplateSpec {
	description: string;
	paths?: string[];
	group?: string | null;
	steps: {
		id: string;
		title: string;
		markers: WorkflowStepSpec["markers"];
		body: string;
	}[];
}

interface WriteTemplateOptions {
	overwrite?: boolean;
}
