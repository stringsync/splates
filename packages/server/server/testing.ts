import { OpenPortProvider } from "core/system";
import { SystemWallClock } from "core/time";
import type { FakeAgent } from "../agents/testing";
import type { Conversation } from "../conversations";
import type { Snapshot } from "../tasks";
import type { Testing } from "../testing";
import type { DevOptions } from "./options";
import { dev } from "./server";

export async function readUntil(
	reader: ReadableStreamDefaultReader<Uint8Array>,
	needle: string,
): Promise<string> {
	let text = "";
	while (!text.includes(needle)) {
		const { value, done } = await reader.read();
		if (done) {
			break;
		}
		text += new TextDecoder().decode(value);
	}
	return text;
}

/**
 * Whether `reader` says `needle` within `ms`. A server that could watch the
 * repo never polls it, so a change it hears of there came from a watch,
 * however long a loaded machine took to tell it.
 */
export async function within(
	reader: ReadableStreamDefaultReader<Uint8Array>,
	needle: string,
	ms: number,
): Promise<boolean> {
	const deadline = Bun.sleep(ms).then(() => false);
	return Promise.race([
		readUntil(reader, needle).then((text) => text.includes(needle)),
		deadline,
	]);
}

/**
 * Whether `check` comes to hold within `ms`, for a change no stream tells
 * of, such as one a page that is not listening fetches.
 */
export async function eventually(
	check: () => Promise<boolean>,
	ms: number,
): Promise<boolean> {
	const until = new SystemWallClock().now() + ms;
	while (!(await check())) {
		if (new SystemWallClock().now() > until) {
			return false;
		}
		await Bun.sleep(50);
	}
	return true;
}

/**
 * Serves `deps` on any port, so concurrent test files cannot collide on a
 * fixed one, for as long as `body` runs.
 */
export async function serving(
	deps: Testing,
	body: (snapshot: () => Promise<Snapshot>, port: number) => Promise<void>,
	opts: DevOptions = {},
): Promise<void> {
	const server = await dev(deps, { ports: OpenPortProvider.any(), ...opts });
	try {
		await body(
			async () =>
				(await (
					await fetch(`http://127.0.0.1:${server.port}/api/snapshot`)
				).json()) as Snapshot,
			server.port,
		);
	} finally {
		await server.disposeAsync();
	}
}

/** A JSON write the way the page makes one: same origin as the host it asked. */
export function json(
	port: number,
	path: string,
	method: string,
	body = {},
): Promise<Response> {
	return fetch(`http://127.0.0.1:${port}${path}`, {
		method,
		headers: {
			origin: `http://127.0.0.1:${port}`,
			"content-type": "application/json",
		},
		body: JSON.stringify(body),
	});
}

/** A post the way the page makes one: same origin as the host it asked. */
export function post(
	port: number,
	path: string,
	body: BodyInit,
	headers = {},
): Promise<Response> {
	return fetch(`http://127.0.0.1:${port}${path}`, {
		method: "POST",
		headers: { origin: `http://127.0.0.1:${port}`, ...headers },
		body,
	});
}

/** A task queued the way the page makes one. */
export function taskForm(
	subject: string | null,
	files: File[] = [],
	keep: string[] = [],
): FormData {
	const form = new FormData();
	if (subject !== null) {
		form.set("subject", subject);
	}
	for (const file of files) {
		form.append("file", file);
	}
	for (const path of keep) {
		form.append("keep", path);
	}
	return form;
}

/**
 * Sets the idle `conversation` to work on a turn `agent` holds until a
 * checkpoint cancels it, so a checkpoint asks it; every turn after plays
 * as `agent.turn` did.
 */
export async function atWork(
	agent: FakeAgent,
	conversation: Conversation,
): Promise<void> {
	const { turn, cancelled } = agent;
	agent.turn = async () => {
		agent.turn = turn;
		while (agent.cancelled === cancelled) {
			await Bun.sleep(1);
		}
		return "cancelled";
	};
	await conversation.prompt("work");
	for (let i = 0; i < 100 && conversation.state.status !== "running"; i++) {
		await Bun.sleep(5);
	}
}
export { autoAllowed, busyCommandOf } from "./busy-run-watch";
export { conflictWarning, earlyWarning } from "./early-warning";
export { eventWaitOf } from "./event-wait-watch";
export { unapprovedWhy, unreviewedWhy } from "./merge-routes";
export { waitingOn } from "./project";
export { RUNNING } from "./release";
export type { DevServer } from "./server";
export { CONNECTIONS, RESTART } from "./shared";
export type { ShipFixBoard } from "./ship-fix-follow-up";
export type { DevFlags } from "./start";
export { TimedLock } from "./timed-lock";
export { UPDATING } from "./update";
export { dev };
