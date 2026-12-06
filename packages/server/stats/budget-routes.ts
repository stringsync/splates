import { fail } from "../exit";
import { Prices } from "../prices";
import type { Project } from "../server/shared";
import { body } from "../server/shared";

/**
 * The API a project's Budget page reads and changes its vet budgets with.
 * Spread one into the project's routes.
 */
export class BudgetRoutes {
	// each route runs `vet budgets` through the repo's `vet` command, so the
	// CLI stays the one place that knows how budgets are kept; each handler is
	// a property, so it can be spread
	readonly #project: Project;

	constructor(project: Project) {
		this.#project = project;
	}

	readonly listBudgets = (): Promise<Response> => this.#run([]);

	/** Sets a role's spend, or with none, gives it back to the configs. */
	readonly setBudget = async (request: Request): Promise<Response> => {
		const role = roleIn(request);
		const { spend } = await body(request);
		return spend === null || spend === undefined
			? this.#run(["reset", role])
			: this.#run(["set", role, String(spend)]);
	};

	/**
	 * Raises a role's limits by `tokens` `for` a while. Send `project: true`
	 * to raise a budget every project shares for this project alone.
	 */
	readonly raiseBudget = async (request: Request): Promise<Response> => {
		const role = roleIn(request);
		const { tokens, for: span, project } = await body(request);
		return this.#run([
			"raise",
			role,
			String(tokens),
			...(span === undefined ? [] : ["--for", String(span)]),
			...(project === true ? ["--project"] : []),
		]);
	};

	/** Stops a role asking anything for a while, like `1d`. */
	readonly pauseBudget = async (request: Request): Promise<Response> => {
		const role = roleIn(request);
		const { for: span } = await body(request);
		return this.#run([
			"pause",
			role,
			...(span === undefined ? [] : ["--for", String(span)]),
		]);
	};

	readonly resumeBudget = (request: Request): Promise<Response> =>
		this.#run(["resume", roleIn(request)]);

	readonly endRaise = (request: Request): Promise<Response> => {
		const id = new URL(request.url).pathname.split("/")[4] ?? "";
		if (!/^\d+$/.test(id)) {
			fail("usage", `no raise ${id}: a raise is named by its number`, { id });
		}
		return this.#run(["end", id]);
	};

	/**
	 * Runs `vet budgets` with `args`, answering with its report, or its
	 * error as the refusal. The args go in as `sh`'s own, never into the
	 * command line, so nothing typed on the page is read by the shell.
	 */
	async #run(args: string[]): Promise<Response> {
		const { service, ps } = this.#project;
		const { exitCode, stdout, stderr } = await ps.spawnCapture(
			[
				"sh",
				"-c",
				`${service.config.vet} "$@"`,
				"sh",
				"budgets",
				...args,
				"--format",
				"json",
			],
			{ cwd: service.git.root },
		);
		if (exitCode !== 0) {
			const message =
				stderr
					.trim()
					.split("\n")
					.at(-1)
					?.replace(/^error: /, "") || `vet budgets exited ${exitCode}`;
			fail("usage", message);
		}
		const report = reportOf(stdout);
		const catalog = await new Prices(this.#project.storage).catalog();
		for (const choices of Object.values(report.models)) {
			for (const choice of choices) {
				const matches = Object.entries(catalog ?? {}).filter(
					([key]) =>
						choice.model !== null &&
						(key === choice.model ||
							key === `anthropic/${choice.model}` ||
							key === `openai/${choice.model}`),
				);
				choice.inputPrice =
					matches.length === 1 ? (matches[0]?.[1].input ?? null) : null;
			}
		}
		return Response.json(report);
	}
}

/** One model scry asks at an effort, and the config naming it, as `vet budgets` reports it. */
interface ModelChoice {
	/** Dollars per million uncached input tokens; null when unpriced. */
	inputPrice?: number | null;
	effort: string;
	model: string | null;
	/** The config naming it; null for vet's own default. */
	from: string | null;
}

interface Report {
	models: Record<string, ModelChoice[]>;
	[key: string]: unknown;
}

/**
 * The report `vet budgets` printed. With no budget set up it may print
 * nothing, or not JSON, which reads as nothing declared rather than a failure.
 */
function reportOf(stdout: string): Report {
	try {
		const report = JSON.parse(stdout) as Partial<Report>;
		return { ...report, models: report.models ?? { som: [], llm: [] } };
	} catch {
		return {
			models: { som: [], llm: [] },
			declared: false,
			roles: (["som", "llm"] as const).map((role) => ({
				role,
				spend: null,
				from: null,
				set: false,
				shared: false,
				standing: [],
				raises: [],
				paused: null,
			})),
		};
	}
}

function roleIn(request: Request): string {
	const role = new URL(request.url).pathname.split("/")[3] ?? "";
	if (role !== "som" && role !== "llm") {
		fail("usage", `a budget is som's or llm's: not ${role}`, { role });
	}
	return role;
}
