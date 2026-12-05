import { describe, expect, it } from "bun:test";
import { FakeFs } from "core/system/testing";
import { FakeTimer } from "core/time/testing";
import { Git, type GitResult, type GitRunner } from "../git";
import { CoordinatorLanding } from "./coordinator-landing";

const ONTO = "1111111111111111111111111111111111111111";
const HEAD = "2222222222222222222222222222222222222222";
const INDEX_LOCK_PATH = "/repo/.git/index.lock";
const INDEX_LOCK_ERROR = `fatal: Unable to create '${INDEX_LOCK_PATH}': File exists.\n\nAnother git process seems to be running in this repository.`;

describe("CoordinatorLanding.fastForward", () => {
	it("recovers when transient index.lock contention clears on retry", async () => {
		const { timer, runner, landing, request } = await setup([
			{ code: 128, stdout: "", stderr: INDEX_LOCK_ERROR },
			{ code: 128, stdout: "", stderr: INDEX_LOCK_ERROR },
			{ code: 0, stdout: "Fast-forward\n", stderr: "" },
		]);

		const pending = landing.land(request);
		const delays: number[] = [];

		await flush();
		expect(runner.mergeCalls).toBe(1);
		expect(timer.timeouts).toHaveLength(1);
		delays.push(...timer.timeouts.map((entry) => entry.delay.ms));
		timer.fireTimeouts();

		await flush();
		expect(runner.mergeCalls).toBe(2);
		expect(timer.timeouts).toHaveLength(1);
		delays.push(...timer.timeouts.map((entry) => entry.delay.ms));
		timer.fireTimeouts();

		const result = await pending;
		expect(result).toEqual({ status: "landed", local: "moved" });
		expect(runner.mergeCalls).toBe(3);
		expect(delays).toEqual([50, 100]);
	});

	it("returns stuck without removing index.lock when contention persists", async () => {
		const { fs, timer, runner, landing, request } = await setup([
			{ code: 128, stdout: "", stderr: INDEX_LOCK_ERROR },
		]);
		await fs.write(INDEX_LOCK_PATH, "held by another git process");

		const pending = landing.land(request);
		const delays: number[] = [];

		while (true) {
			await flush();
			if (timer.timeouts.length === 0) {
				break;
			}
			delays.push(...timer.timeouts.map((entry) => entry.delay.ms));
			timer.fireTimeouts();
		}

		const result = await pending;
		expect(result).toEqual({
			status: "landed",
			local: { stuck: INDEX_LOCK_ERROR },
		});
		expect(runner.mergeCalls).toBe(6);
		expect(delays).toEqual([50, 100, 200, 400, 800]);
		expect(await fs.read(INDEX_LOCK_PATH)).toBe("held by another git process");
	});

	it("fails immediately without retrying on non-lock errors", async () => {
		const dirtyError =
			"error: Your local changes to the following files would be overwritten by merge:\n\tREADME.md";
		const { timer, runner, landing, request } = await setup([
			{ code: 1, stdout: "", stderr: dirtyError },
		]);

		const result = await landing.land(request);
		expect(result).toEqual({
			status: "landed",
			local: { stuck: dirtyError },
		});
		expect(runner.mergeCalls).toBe(1);
		expect(timer.timeouts).toHaveLength(0);
	});
});

class FakeLandingRunner implements GitRunner {
	mergeCalls = 0;

	constructor(private readonly mergeResults: GitResult[]) {}

	async git(_cwd: string, args: string[]): Promise<GitResult> {
		const rest = args[0] === "--no-optional-locks" ? args.slice(1) : args;
		const [cmd] = rest;
		if (cmd === "ls-remote") {
			return {
				code: 0,
				stdout: `${ONTO}\trefs/heads/main\n${HEAD}\trefs/heads/splates/alpha\n`,
				stderr: "",
			};
		}
		if (
			cmd === "cat-file" ||
			cmd === "merge-base" ||
			cmd === "push" ||
			cmd === "update-ref"
		) {
			return { code: 0, stdout: "", stderr: "" };
		}
		if (cmd === "worktree" && rest[1] === "list") {
			return {
				code: 0,
				stdout: `worktree /repo\nHEAD ${ONTO}\nbranch refs/heads/main\n\n`,
				stderr: "",
			};
		}
		if (cmd === "merge" && rest[1] === "--ff-only") {
			const index = Math.min(this.mergeCalls, this.mergeResults.length - 1);
			this.mergeCalls += 1;
			return (
				this.mergeResults[index] ?? {
					code: 1,
					stdout: "",
					stderr: "no merge result configured",
				}
			);
		}
		return {
			code: 1,
			stdout: "",
			stderr: `unexpected git args: ${args.join(" ")}`,
		};
	}
}

function flush(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

async function setup(mergeResults: GitResult[]) {
	const fs = new FakeFs();
	const timer = new FakeTimer();
	const lease = "/repo/.splates/merge.lock";
	await fs.write(
		`${lease}/holder.json`,
		JSON.stringify({ pid: 42, hostname: "host" }),
	);
	const runner = new FakeLandingRunner(mergeResults);
	const git = new Git("/repo", { fs, run: runner });
	const landing = new CoordinatorLanding({
		git,
		fs,
		config: { remote: "origin", trunk: "main" },
		lease,
		timer,
	});
	const request = {
		task: "alpha",
		onto: ONTO,
		head: HEAD,
		holder: { pid: 42, hostname: "host" },
	};
	return { fs, timer, runner, landing, request };
}
