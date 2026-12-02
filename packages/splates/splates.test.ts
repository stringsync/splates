import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { basename, join } from "node:path";
import { REFUSED, SERVING } from "@splates/server/server";
import { Testing } from "@splates/server/testing";
import type { SpawnOptions } from "core/system";
import { FakeTimer } from "core/time/testing";
import { splates } from "./splates";

/**
 * The cli in this process, run with fakes: the same commands `e2e.test.ts`
 * spawns, minus the subprocess. What it proves is the wiring, that every
 * dependency an action uses arrives through `run`.
 */
describe("splates cli", () => {
	let env: Testing;
	let deps: Parameters<typeof splates.run>[0];

	beforeEach(async () => {
		env = await Testing.open();
		env.ps.cd(env.root);
		// Setup probes each agent's CLI; asking the machine's real ones is slow
		// and makes the result depend on what is installed, so none is found.
		const spawnCapture = env.ps.spawnCapture.bind(env.ps);
		const ps = Object.assign(Object.create(env.ps), {
			spawnCapture: (argv: string[], opts?: SpawnOptions) =>
				argv[0] === "git"
					? spawnCapture(argv, opts)
					: Promise.resolve({ exitCode: 127, stdout: "", stderr: "" }),
		});
		deps = {
			log: env.log,
			fs: env.fs,
			ps,
			assets: env.assets,
			secrets: env.secrets,
			fetch: Object.assign(
				() => Promise.reject(new Error("no network in a test")),
				{ preconnect: () => {} },
			),
		};
	});

	afterEach(() => env.disposeAsync());

	it("runs its commands against the dependencies it is given", async () => {
		await splates.run(deps, ["add", "alpha", "--goal", "land it"]);
		await splates.run(deps, ["list", "--json"]);

		const rows = JSON.parse(String(env.log.entries.at(-1)?.message));
		expect(rows).toMatchObject([{ task: "alpha", status: "working" }]);
		expect(
			await env.fs.exists(join(`${env.root}-splates.noindex`, "alpha")),
		).toBe(true);
	});

	it("reads the machine and says whether it is busy, with no server", async () => {
		const machineTimer = new FakeTimer();
		const machineDeps = { ...deps, machineTimer };
		const json = splates.run(machineDeps, ["machine", "--json"]);
		// Wait for the rejected server probe to fall back to local sampling.
		for (let i = 0; i < 4 && machineTimer.timeouts.length === 0; i++) {
			await Promise.resolve();
		}
		expect(machineTimer.timeouts.map(({ delay }) => delay.ms)).toEqual([1000]);
		machineTimer.fireTimeouts();
		await json;

		const reading = JSON.parse(String(env.log.entries.at(-1)?.message));
		expect(typeof reading.busy).toBe("boolean");
		expect(reading.status).toBe(reading.busy ? "busy" : "not busy");
		expect(reading.cores).toBeGreaterThan(0);
		expect(reading.cpu).toBeGreaterThanOrEqual(0);

		const human = splates.run(machineDeps, ["machine"]);
		for (let i = 0; i < 4 && machineTimer.timeouts.length === 0; i++) {
			await Promise.resolve();
		}
		expect(machineTimer.timeouts.map(({ delay }) => delay.ms)).toEqual([1000]);
		machineTimer.fireTimeouts();
		await human;
		expect(String(env.log.entries.at(-1)?.message)).toMatch(
			/^(not )?busy: CPU \d+%, memory \d+%, load [\d.]+ on \d+ cores/,
		);
	});

	it("prints the roster from outside any repository", async () => {
		const away = join(env.splatesHome, "..");
		await env.fs.mkdir(away);
		env.ps.cd(away);
		await splates.run(deps, ["agents", "--json"]);

		const roster = JSON.parse(String(env.log.entries.at(-1)?.message));
		expect(roster.map((agent: { id: string }) => agent.id)).toEqual([
			"claude",
			"codex",
			"kimi",
			"antigravity",
		]);
		expect(await env.fs.exists(join(env.splatesHome, "agents.json"))).toBe(
			true,
		);
	});

	it("prints each agent's quota left from the limits splates server kept", async () => {
		await env.fs.write(
			join(env.splatesHome, "limits.json"),
			JSON.stringify({
				format: 1,
				agents: {
					claude: [
						{
							window: "seven_day",
							used: 0.25,
							resets: "2999-01-01T00:00:00.000Z",
							at: "2026-11-26T11:00:00.000Z",
						},
					],
				},
			}),
		);
		await splates.run(deps, ["agents", "--quota", "--json"]);

		const rows = JSON.parse(String(env.log.entries.at(-1)?.message));
		const opus = rows.find(
			(row: { agent: string; model: string }) =>
				row.agent === "claude" && row.model === "opus",
		);
		expect(opus).toEqual({
			agent: "claude",
			model: "opus",
			left: 0.75,
			window: "seven_day",
			resets: "2999-01-01T00:00:00.000Z",
			at: "2026-11-26T11:00:00.000Z",
		});
		expect(
			rows.find((row: { agent: string }) => row.agent === "codex").left,
		).toBeNull();
	});

	it("prints setup's progress and skips a step from outside any repository", async () => {
		const away = join(env.splatesHome, "..");
		await env.fs.mkdir(away);
		env.ps.cd(away);
		await splates.run(deps, ["setup", "dictation", "--skip"]);
		await splates.run(deps, ["setup", "--json"]);

		const progress = JSON.parse(String(env.log.entries.at(-1)?.message));
		expect(progress.next).toStartWith("claude-");
		expect(
			progress.areas.find((area: { id: string }) => area.id === "dictation")
				.skipped,
		).toBe(2);
	});

	it("prints what undoing an area would forget, and undoes nothing", async () => {
		await env.secrets.device.set("OPENAI_API_KEY", "sk-test");

		await splates.run(deps, ["setup", "dictation", "--undo", "--json"]);

		const plan = JSON.parse(String(env.log.entries.at(-1)?.message));
		expect(plan).toMatchObject({
			area: "dictation",
			creds: [{ name: "OPENAI_API_KEY", keptFor: null }],
			refused: null,
		});
		expect(await env.secrets.device.get("OPENAI_API_KEY")).toBe("sk-test");
	});

	it("edits the queued tasks added beside a started one", async () => {
		await splates.run(deps, ["add", "alpha", "--goal", "land it"]);
		await env.fs.write(join(env.root, "a.png"), "a");
		await splates.run(deps, [
			"task",
			"add",
			"write docs",
			"the CLI first",
			"--slug",
			"cli-docs",
			"--file",
			"a.png",
		]);
		// Task alpha took number 1, so the queued task is numbered after it.
		const [queued] = await env.tasks.all();
		const id = queued?.id ?? 0;
		expect(id).toBe(2);
		const [attached = ""] = queued?.files ?? [];
		await splates.run(deps, [
			"task",
			"update",
			String(id),
			"--subject",
			"write the docs",
			"--slug",
			"docs",
			"--position",
			"1",
			"--remove-file",
			basename(attached),
		]);
		expect((await env.tasks.find(id)).state).toMatchObject({
			subject: "write the docs",
			slug: "docs",
			text: "the CLI first",
			position: 1,
			files: [],
		});

		await splates.run(deps, ["log", "--json"]);
		const entries = JSON.parse(String(env.log.entries.at(-1)?.message));
		expect(entries.map((entry: { action: string }) => entry.action)).toContain(
			"task update",
		);
	});

	it("reports a refusal as a reason, a message and an exit code", async () => {
		await splates.run(deps, ["claim", "nope"]);

		expect(env.out()).toContain('"reason":"not_found"');
		expect(env.proc.lastExit()).toBe(8);
	});

	it("refuses a task with no Goal, and writes the one it is given into its plan", async () => {
		await splates.run(deps, ["add", "alpha"]);

		expect(env.out()).toContain('"reason":"usage"');
		expect(env.out()).toContain("--goal");
		expect((await env.service.find("alpha")).gone).toBe(true);

		await splates.run(deps, [
			"add",
			"alpha",
			"--goal",
			"Stop the 413 retries.",
		]);
		const { path } = await env.service.find("alpha");
		expect(await env.fs.read(join(path, "SPLATES.md"))).toContain(
			"## After\n\nStop the 413 retries.",
		);
		expect((await env.journal.tail(1))[0]).toMatchObject({
			action: "add",
			goal: "Stop the 413 retries.",
		});
	});

	it("refuses to add a task with no detail", async () => {
		await splates.run(deps, ["task", "add", "Fix it", "  ", "--slug", "f"]);
		expect(env.out()).toContain('"reason":"usage"');

		await splates.run(deps, ["task", "show", "1"]);
		expect(env.out()).toContain('"reason":"not_found"');
	});

	it("logs the task it queues, with where it went", async () => {
		await splates.run(deps, [
			"task",
			"add",
			"first",
			"A detail for whoever picks it up.",
			"--slug",
			"first",
		]);
		await splates.run(deps, [
			"task",
			"add",
			"Upload retries forever on a 413",
			"A detail for whoever picks it up.",
			"--slug",
			"upload-413",
			"--position",
			"1",
			"--lane",
			"new",
		]);

		expect((await env.journal.tail(1))[0]).toMatchObject({
			action: "task add",
			reason: null,
			number: 2,
			subject: "Upload retries forever on a 413",
			lane: 1,
			position: 1,
		});
	});

	it("defers a task with why it stopped and each blocker it names", async () => {
		await splates.run(deps, [
			"task",
			"add",
			"build the client",
			"A detail for whoever picks it up.",
			"--slug",
			"c",
		]);
		await splates.run(deps, ["add", "alpha", "--goal", "retry on 413"]);
		await splates.run(deps, [
			"defer",
			"alpha",
			"--why",
			"It needs the new client.",
			"--blocked-by",
			"1",
		]);

		await splates.run(deps, ["task", "show", "3"]);
		expect(env.out()).toContain("task 3 retry on 413");
		expect(env.out()).toContain("(blocked): It needs the new client.");
		expect(env.out()).toContain("[ ] #1 build the client (available)");
	});

	it("rejects blocked and redo on remove with a hint to use defer, and refuses both --queue and --board on defer", async () => {
		await splates.run(deps, ["add", "alpha", "--goal", "retry on 413"]);

		await splates.run(deps, ["remove", "alpha", "--reason", "blocked"]);
		expect(env.out()).toContain('"reason":"usage"');
		expect(env.out()).toContain("splates defer");

		env.log.clear();
		await splates.run(deps, ["remove", "alpha", "--reason", "redo"]);
		expect(env.out()).toContain('"reason":"usage"');
		expect(env.out()).toContain("splates defer");

		env.log.clear();
		await splates.run(deps, [
			"defer",
			"alpha",
			"--queue",
			"--board",
			"--why",
			"Conflicting flags.",
		]);
		expect(env.out()).toContain('"reason":"usage"');
		expect(env.out()).toContain("not both");

		env.log.clear();
		await splates.run(deps, [
			"defer",
			"alpha",
			"--board",
			"--why",
			"Set aside on the board.",
		]);
		expect(env.out()).toContain("returned to the board (unqueued)");
	});

	it("links every task a repeated or comma-listed --blocked-by names", async () => {
		await splates.run(deps, [
			"task",
			"add",
			"a",
			"A detail for whoever picks it up.",
			"--slug",
			"a",
		]);
		await splates.run(deps, [
			"task",
			"add",
			"b",
			"A detail for whoever picks it up.",
			"--slug",
			"b",
		]);
		await splates.run(deps, [
			"task",
			"add",
			"c",
			"A detail for whoever picks it up.",
			"--slug",
			"c",
		]);
		await splates.run(deps, [
			"task",
			"add",
			"d",
			"A detail for whoever picks it up.",
			"--slug",
			"d",
			"--blocked-by",
			"1",
			"--blocked-by",
			"2",
		]);
		await splates.run(deps, ["task", "update", "4", "--blocked-by", "3"]);

		await splates.run(deps, ["task", "show", "4"]);
		expect(env.out()).toMatch(/blocked.*1.*2.*3/s);
	});

	it("lists the thinking levels an agent offers, starts a task on one, and refuses any other", async () => {
		await env.fs.write(
			join(env.splatesHome, "offered.json"),
			JSON.stringify({
				format: 1,
				agents: {
					claude: [
						{
							id: "effort",
							name: "Effort",
							type: "select",
							category: "thought_level",
							current: "default",
							options: ["default", "low", "high"].map((value) => ({
								value,
								name: value,
								description: null,
							})),
						},
					],
				},
			}),
		);
		await splates.run(deps, ["agents"]);
		expect(env.out()).toContain("THINKING  default, low, high");

		await splates.run(deps, [
			"add",
			"alpha",
			"--goal",
			"Style it.",
			"--agent",
			"claude",
			"--effort",
			"max",
		]);
		expect(env.proc.lastExit()).toBe(1);
		expect(env.out()).toContain("use one of default, low, high");

		await splates.run(deps, [
			"add",
			"alpha",
			"--goal",
			"Style it.",
			"--agent",
			"claude",
			"--effort",
			"High",
		]);
		expect((await env.service.find("alpha")).state?.dispatch).toMatchObject({
			agent: "claude",
			effort: "high",
		});

		await splates.run(deps, [
			"task",
			"add",
			"Restyle the header",
			"A detail for whoever picks it up.",
			"--slug",
			"header-style",
			"--agent",
			"claude",
			"--effort",
			"low",
		]);
		expect((await env.tasks.all()).at(-1)?.state.assignee).toEqual({
			agent: "claude",
			effort: "low",
		});
	});

	it("refuses a port that cannot exist rather than trying to listen", async () => {
		// As the supervisor runs it.
		env.proc.env[SERVING] = "1";
		await splates.run(deps, ["server", "--port", "99999"]);

		expect(env.out()).not.toContain("  reply ");
		expect(env.proc.lastExit()).toBe(REFUSED);
	});

	it("says no tunnel is saved, and requests the token a setup needs", async () => {
		await splates.run(deps, ["tunnel", "status"]);
		expect(env.out()).toContain("no tunnel saved");

		await splates.run(deps, [
			"tunnel",
			"setup",
			"splates.example.com",
			"--email",
			"me@example.com",
		]);
		expect(env.out()).toContain("requested on the Creds page");
		expect(env.proc.lastExit()).toBe(25);
		expect(await env.creds.requests()).toMatchObject([
			{ name: "SPLATES_CLOUDFLARE_API_TOKEN", scope: "device", status: "open" },
		]);
	});
});
