import { z } from "zod";
import { fail } from "../exit";
import { body } from "../server/shared";
import type { Governor } from "./engine";
import type { WorkloadUsage } from "./ledger";
import { SettingsPatch } from "./settings";
import type { HostSample, HostTelemetry } from "./telemetry";
import type { HealthState, HealthWatch } from "./trials";
import type { WorkloadClass } from "./workload";

/**
 * `/api/governor`: the governor's state and settings with its health watch,
 * the telemetry it reads, the workloads by class, and its decisions and
 * breaker events.
 */
export class GovernorRoutes {
	constructor(
		private readonly governor: Governor,
		private readonly telemetry: Pick<HostTelemetry, "samples" | "workloads"> &
			Partial<Pick<HostTelemetry, "processes">>,
		/** The health watch, once it runs; null before. */
		private readonly watch: () => HealthWatch | null = () => null,
		/** Recent triage-agent conversations triggered by `governor.triage`. */
		private readonly triage: () =>
			| Promise<TriageLink[]>
			| TriageLink[] = () => [],
	) {}

	readonly read = async (): Promise<Response> =>
		Response.json(await this.#envelope());

	/** Lays `{mode?, flags?, target?, memory?, resetDefaults?, unlock?}` over the settings. */
	readonly update = async (request: Request): Promise<Response> => {
		const parsed = SettingsPatch.safeParse(await body(request));
		if (!parsed.success) {
			fail("usage", `governor settings: ${parsed.error.message}`);
		}
		await this.governor.update(parsed.data);
		await this.watch()?.check();
		return Response.json(await this.#envelope());
	};

	/** `POST /api/governor/overrides`: sets a temporary pause, protect, or drain override. */
	readonly setOverride = async (request: Request): Promise<Response> => {
		const parsed = OverrideRequest.safeParse(await body(request));
		if (!parsed.success) {
			fail("usage", `governor override: ${parsed.error.message}`);
		}
		await this.governor.setOverride(parsed.data);
		await this.watch()?.check();
		return Response.json(await this.#envelope());
	};

	/** `DELETE /api/governor/overrides`: clears pause (`?kind=pause`), one workload (`?workload=id`), or all. */
	readonly clearOverride = async (request: Request): Promise<Response> => {
		const params = new URL(request.url).searchParams;
		const kind = params.get("kind");
		const workloadId = params.get("workload");
		if (kind === "pause") {
			await this.governor.clearOverride({ kind: "pause" });
		} else if (workloadId !== null && workloadId !== "") {
			await this.governor.clearOverride({ workloadId });
		} else {
			await this.governor.clearOverride({ all: true });
		}
		await this.watch()?.check();
		return Response.json(await this.#envelope());
	};

	/** `POST /api/governor/admit` with `{id}`: admits a held start immediately. */
	readonly admit = async (request: Request): Promise<Response> => {
		const parsed = IdRequest.safeParse(await body(request));
		if (!parsed.success) {
			fail("usage", `governor admit: ${parsed.error.message}`);
		}
		const admitted = await this.governor.admitNow(parsed.data.id);
		return Response.json({ admitted, state: await this.#envelope() });
	};

	/** `POST /api/governor/stop` with `{id}`: stops one non-protected workload under Critical memory. */
	readonly stop = async (request: Request): Promise<Response> => {
		const parsed = IdRequest.safeParse(await body(request));
		if (!parsed.success) {
			fail("usage", `governor stop: ${parsed.error.message}`);
		}
		const stopped = await this.governor.stopWorkload(parsed.data.id);
		return Response.json({ stopped, state: await this.#envelope() });
	};

	/** `GET /api/governor/health`: the trials, their verdicts and the locks. */
	readonly health = async (): Promise<Response> =>
		Response.json(this.#health());

	/** `PUT /api/governor/health` with `{paused}`: pauses or resumes the trials. */
	readonly updateHealth = async (request: Request): Promise<Response> => {
		const given = await body(request);
		if (typeof given.paused !== "boolean") {
			fail("usage", "governor health: send {paused: true or false}");
		}
		const watch = this.watch();
		if (watch === null) {
			fail("uninitialized", "the governor's health watch is not running yet");
		}
		return Response.json(await watch.pause(given.paused));
	};

	#health(): HealthState | null {
		return this.watch()?.state() ?? null;
	}

	async #envelope() {
		const triage = await Promise.resolve(this.triage()).catch(() => []);
		return { ...this.governor.state(), health: this.#health(), triage };
	}

	/** The samples of the last `?seconds=` (300 by default, 900 at most), without per-workload detail. */
	readonly samples = async (request: Request): Promise<Response> => {
		const asked = Number(new URL(request.url).searchParams.get("seconds"));
		const seconds = Number.isFinite(asked) && asked > 0 ? asked : 300;
		const all = this.telemetry.samples();
		const newest = all.at(-1)?.at ?? 0;
		const since = newest - Math.min(seconds, MAX_SECONDS) * 1000;
		return Response.json(
			all
				.filter((each) => each.at > since)
				.map(
					({ workloads: _, ...rest }): Omit<HostSample, "workloads"> => rest,
				),
		);
	};

	readonly workloads = async (): Promise<Response> => {
		const groups: GovernorWorkloads = {
			active: [],
			queued: this.governor.state().held,
			protected: [],
			exclusive: [],
			other: [],
		};
		for (const use of this.telemetry.workloads()) {
			const view = viewOf(use);
			switch (use.workload.class) {
				case "protected":
					groups.protected.push(view);
					break;
				case "exclusive":
					groups.exclusive.push(view);
					break;
				case "normal":
				case "background":
					groups.active.push(view);
					break;
				default:
					groups.other.push(view);
			}
		}
		return Response.json(groups);
	};

	/** The processes held by `?workload=` (or all when omitted) at the newest sample. */
	readonly processes = async (request: Request): Promise<Response> => {
		const workload = new URL(request.url).searchParams.get("workload");
		const all = this.telemetry.processes?.() ?? [];
		return Response.json(
			workload === null
				? all
				: all.filter((each) => each.workload === workload),
		);
	};

	/** The newest `?limit=` decisions (all kept by default), oldest first. */
	readonly decisions = async (request: Request): Promise<Response> => {
		const limit = Number(new URL(request.url).searchParams.get("limit"));
		return Response.json(
			this.governor.decisions(
				Number.isInteger(limit) && limit > 0 ? limit : undefined,
			),
		);
	};

	readonly events = async (): Promise<Response> =>
		Response.json(this.governor.events());
}

function viewOf(use: WorkloadUsage): WorkloadView {
	return {
		id: use.workload.id,
		kind: use.workload.kind,
		class: use.workload.class,
		label: use.workload.label,
		task: use.workload.task,
		cpu: use.cpu,
		memory: use.memory,
		processes: use.processes,
		background: use.background,
	};
}

/** The most telemetry samples one read returns: the 15 minutes kept. */
const MAX_SECONDS = 900;

/** A triage-agent conversation triggered by a governor health signal. */
export interface TriageLink {
	id: string;
	project: string;
	title: string;
	startedAt: string;
	archived: boolean;
}

/** One workload as the routes show it. */
export interface WorkloadView {
	id: string;
	kind: string;
	class: WorkloadClass | null;
	label: string;
	task: string | null;
	cpu: number;
	memory: number;
	processes: number;
	/** CPU at background QoS, in cores; null where unknown. */
	background: number | null;
}

/** What uses or wants the machine, by how the governor treats it. */
export interface GovernorWorkloads {
	/** Running and governed as Normal or Background. */
	active: WorkloadView[];
	/** Starts the governor holds, or in `simulate` would. */
	queued: { id: string; label: string; since: number; reason: string }[];
	protected: WorkloadView[];
	exclusive: WorkloadView[];
	/** Other apps, which nothing governs. */
	other: WorkloadView[];
}

const OverrideRequest = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("pause"),
		minutes: z.number().min(1).max(1440),
	}),
	z.object({
		kind: z.enum(["protect", "drain"]),
		workloadId: z.string().min(1),
		label: z.string().optional(),
		minutes: z.number().min(1).max(1440),
	}),
]);

const IdRequest = z.object({ id: z.string().min(1) });
