import { z } from "zod";
import { fail } from "../exit";
import { body } from "../server/shared";
import type { ExclusiveLeases } from "./leases";

const Requested = z.object({ label: z.string().min(1), pid: z.number().int() });

const Ran = z.object({
	id: z.string(),
	arm: z.enum(["run", "baseline", "candidate"]),
	start: z.number(),
	end: z.number(),
	exitCode: z.number().int(),
});

/**
 * `/api/governor/leases`: the exclusive benchmark leases `splates exclusive`
 * asks for, beats, reports runs to and releases.
 */
export class LeaseRoutes {
	constructor(private readonly leases: ExclusiveLeases) {}

	/** `GET` with `?id=`: that lease, counted as its heartbeat; without, every lease. */
	readonly read = async (request: Request): Promise<Response> => {
		const id = new URL(request.url).searchParams.get("id");
		if (id === null) {
			return Response.json({ leases: this.leases.list() });
		}
		return found(await this.leases.beat(id), id);
	};

	/** `POST {label, pid}`: asks for a lease for the benchmark under `pid`. */
	readonly request = async (request: Request): Promise<Response> => {
		const parsed = Requested.safeParse(await body(request));
		if (!parsed.success) {
			fail("usage", `exclusive lease: ${parsed.error.message}`);
		}
		return Response.json(
			await this.leases.request(parsed.data.label, parsed.data.pid),
		);
	};

	/** `POST {id, arm, start, end, exitCode}` to `/runs`: judges one run of the lease. */
	readonly run = async (request: Request): Promise<Response> => {
		const parsed = Ran.safeParse(await body(request));
		if (!parsed.success) {
			fail("usage", `exclusive run: ${parsed.error.message}`);
		}
		const { id, ...run } = parsed.data;
		return found(await this.leases.run(id, run), id);
	};

	/** `DELETE` with `?id=`: releases the lease. */
	readonly release = async (request: Request): Promise<Response> => {
		const id = new URL(request.url).searchParams.get("id") ?? "";
		return found(await this.leases.release(id), id);
	};
}

function found(value: unknown, id: string): Response {
	return value === null
		? Response.json({ error: `no lease ${id}` }, { status: 404 })
		: Response.json(value);
}
