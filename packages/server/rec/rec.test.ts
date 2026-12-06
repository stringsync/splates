import { describe, expect, it } from "bun:test";
import { FakePs } from "core/system/testing";
import { recPrompt } from "./browser";
import { Rec } from "./rec";
import { onThisMachine } from "./testing";

const LOCAL = "http://localhost:4410";
const over = (host: string) =>
	new Request("http://x/api/rec/open", { headers: { host } });

describe("Rec", () => {
	it("is unavailable when the rec command fails", async () => {
		const ps = new FakePs();
		ps.simulate(async () => 127);
		const state = await new Rec(ps).state();

		expect(state.available).toBe(false);
		expect(state.sources).toEqual([]);
	});

	it.each([
		["localhost:4269", true],
		["127.0.0.1:4269", true],
		["splates.example.com", false],
	])(
		"tells a page on %s whether it is on rec's machine: %p",
		async (host, here) => {
			const ps = new FakePs();
			ps.simulate(async () => 127);
			const response = await new Rec(ps).read(
				new Request("http://x/api/rec", { headers: { host } }),
			);

			expect((await response.json()).here).toBe(here);
		},
	);

	it("starts rec with the name, page, containers and files chosen", () => {
		const ps = new FakePs();
		new Rec(ps).open({
			name: "brave-otter",
			url: "http://localhost:3000",
			docker: ["web-1", "db-1"],
			tails: ["/tmp/dev.log"],
		});

		expect(ps.getCalls()).toEqual([
			"rec record --name brave-otter --url http://localhost:3000 --docker=web-1,db-1 --tail /tmp/dev.log",
		]);
	});

	it("passes --random-names only when randomNames is true", async () => {
		const ps = new FakePs();
		ps.setCaptureOutput(JSON.stringify({ running: false }), "");
		const rec = new Rec(ps);

		const suggested = await rec.start(
			new Request("http://x/api/rec/open", {
				method: "POST",
				body: JSON.stringify({
					name: "brave-otter",
					randomNames: true,
					url: "about:blank",
					docker: [],
					tails: [],
				}),
			}),
		);
		expect(suggested.status).toBe(204);

		const custom = await rec.start(
			new Request("http://x/api/rec/open", {
				method: "POST",
				body: JSON.stringify({
					name: "checkout-bug",
					randomNames: false,
					url: "about:blank",
					docker: [],
					tails: [],
				}),
			}),
		);
		expect(custom.status).toBe(204);

		const recordCalls = ps
			.getCalls()
			.filter((call) => call.startsWith("rec record"));
		expect(recordCalls).toEqual([
			"rec record --name brave-otter --url about:blank --random-names",
			"rec record --name checkout-bug --url about:blank",
		]);
	});

	it("fetches each declared log source picked, with its zone, in the project's root", async () => {
		const ps = new FakePs();
		ps.setCaptureOutput(JSON.stringify({ running: false }), "");
		const rec = new Rec(ps, {
			logSources: {
				find: async () => ({
					root: "/repo",
					rec: {
						logs: [
							{ name: "api", command: "bin/logs api --since {since}" },
							{ name: "db", command: "bin/logs db", zone: "utc" },
							{ name: "web", command: "bin/logs web" },
						],
					},
				}),
			},
		});
		const response = await rec.start(
			new Request("http://x/api/rec/open", {
				method: "POST",
				body: JSON.stringify({
					name: "a",
					url: "about:blank",
					docker: [],
					tails: [],
					logs: ["db", "api"],
				}),
			}),
		);

		expect(response.status).toBe(204);
		const at = ps.getCalls().findIndex((call) => call.startsWith("rec record"));
		expect(ps.getCalls()[at]).toBe(
			"rec record --name a --url about:blank --logs api=bin/logs api --since {since} --logs db@utc=bin/logs db",
		);
		expect(ps.getCallDirs()[at]).toBe("/repo");
	});

	it("refuses a log source the project does not declare, running nothing", async () => {
		const ps = new FakePs();
		ps.setCaptureOutput(JSON.stringify({ running: false }), "");
		const rec = new Rec(ps, {
			logSources: {
				find: async () => ({
					root: "/repo",
					rec: { logs: [{ name: "api", command: "bin/logs api" }] },
				}),
			},
		});
		const response = await rec.start(
			new Request("http://x/api/rec/open", {
				method: "POST",
				body: JSON.stringify({
					name: "a",
					url: "about:blank",
					docker: [],
					tails: [],
					logs: ["rm -rf ~"],
				}),
			}),
		);

		expect(response.status).toBe(400);
		expect(await response.text()).toContain("no log source");
		expect(ps.getChildren()).toEqual([]);
	});

	it("offers the declared log sources to the page, or why they cannot be read", async () => {
		const ps = new FakePs();
		ps.simulate(async () => 127);
		const page = new Request("http://x/api/rec", {
			headers: { host: "localhost:4269" },
		});
		const offered = await new Rec(ps, {
			logSources: {
				find: async () => ({
					root: "/repo",
					rec: {
						logs: [{ name: "api", command: "bin/logs api", label: "API" }],
					},
				}),
			},
		}).read(page);
		expect((await offered.json()).logs).toEqual([
			{ name: "api", command: "bin/logs api", label: "API" },
		]);

		const broken = await new Rec(ps, {
			logSources: {
				find: async () => ({
					root: "/repo",
					rec: { logs: [{ name: "API", command: "x" }] },
				}),
			},
		}).read(page);
		expect((await broken.json()).logsError).toContain("lowercase");
	});

	it.each([
		["bun /x/rec record --name a --url about:blank", true],
		["bun /x/rec --name a --url about:blank", true],
		["rec --url about:blank", true],
		["bun /mono/rec/packages/rec/index.ts --name a --url about:blank", true],
		["bun /mono/rec/packages/rec/index.ts record --url about:blank", true],
		["bun /x/rec sessions list --json", false],
		["bun /mono/rec/packages/rec/index.ts status", false],
		["/Applications/Rec.app/Contents/MacOS/Rec --flag", false],
	])("finds a recording rec in %s: %p", async (command, found) => {
		const ps = new FakePs();
		ps.setProcesses([{ pid: 7, ppid: 1, pgid: 7, tpgid: 0, command }]);
		const rec = new Rec(ps);

		expect(await rec.interrupt()).toBe(found);
	});

	it("interrupts a rec it did not start by pid, and reports none running", async () => {
		const ps = new FakePs();
		const rec = new Rec(ps);
		expect(await rec.interrupt()).toBe(false);

		ps.setProcesses([
			{
				pid: 900,
				ppid: 1,
				pgid: 900,
				tpgid: 0,
				command: "bun /x/rec record --name a --url about:blank",
			},
			{ pid: 901, ppid: 1, pgid: 901, tpgid: 0, command: "vim record.ts" },
		]);
		expect(await rec.interrupt()).toBe(true);
		expect(ps.getCalls()).toContain("kill -INT 900");
		expect(ps.getCalls()).not.toContain("kill -INT 901");
	});

	it("closes the rec it started", async () => {
		const ps = new FakePs();
		const rec = new Rec(ps);

		rec.open({ name: "a", url: "about:blank", docker: [], tails: [] });
		expect(await rec.interrupt()).toBe(true);
		expect(ps.getChildren()[0]?.signals).toEqual(["SIGINT"]);
	});

	it("waits while rec still processes sessions, then kills it only when it goes quiet", async () => {
		const ps = new FakePs();
		ps.setCaptureOutput(
			JSON.stringify({ running: true, processing: ["a"] }),
			"",
		);
		const rec = new Rec(ps, { pollMs: 5, graceMs: 40 });
		rec.open({ name: "a", url: "about:blank", docker: [], tails: [] });
		const child = ps.getChildren()[0] as ReturnType<FakePs["start"]>;
		const signals: string[] = [];
		const die = child.kill.bind(child);
		// rec ignores SIGINT while it finishes; only SIGKILL ends it.
		child.kill = (signal) => {
			signals.push(signal ?? "SIGTERM");
			const ends = { SIGKILL: die } as Record<string, typeof die>;
			ends[signal ?? "SIGTERM"]?.("SIGKILL");
		};
		const stopping = rec.interrupt();
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(signals).toEqual(["SIGINT"]);

		ps.setCaptureOutput(JSON.stringify({ running: true }), "");
		await stopping;
		expect(signals).toEqual(["SIGINT", "SIGKILL"]);
	});

	it("returns without killing when rec exits by itself", async () => {
		const ps = new FakePs();
		ps.setCaptureOutput(
			JSON.stringify({ running: true, processing: ["a"] }),
			"",
		);
		const rec = new Rec(ps, { pollMs: 5, graceMs: 40 });
		rec.open({ name: "a", url: "about:blank", docker: [], tails: [] });
		const child = ps.getChildren()[0];
		const stopping = rec.interrupt();
		await new Promise((resolve) => setTimeout(resolve, 30));
		child?.exit(0);
		await stopping;
		expect(child?.signals).toEqual(["SIGINT"]);
	});

	it("onThisMachine opens a page of this server reached over a tunnel on localhost", () => {
		expect(
			onThisMachine(
				"https://splates.example.dev/plans/a.html?x=1#top",
				over("splates.example.dev"),
				LOCAL,
			),
		).toBe("http://localhost:4410/plans/a.html?x=1#top");
	});

	it("onThisMachine leaves a page already on this machine, or another site, as it is", () => {
		expect(
			onThisMachine("http://localhost:4410/a", over("localhost:4410"), LOCAL),
		).toBe("http://localhost:4410/a");
		expect(
			onThisMachine("https://other.dev/a", over("splates.example.dev"), LOCAL),
		).toBe("https://other.dev/a");
		expect(
			onThisMachine("about:blank", over("splates.example.dev"), LOCAL),
		).toBe("about:blank");
	});

	it("onThisMachine leaves the URL when the server is not yet listening", () => {
		expect(onThisMachine("https://s.dev/a", over("s.dev"), null)).toBe(
			"https://s.dev/a",
		);
	});

	it("passes --on-processed-url and a per-run token when localOrigin is known", () => {
		const ps = new FakePs();
		new Rec(ps, { localOrigin: () => LOCAL }).open({
			name: "brave-otter",
			url: "about:blank",
			docker: [],
			tails: [],
		});

		const call = ps.getCalls()[0] ?? "";
		expect(call).toContain(`--on-processed-url ${LOCAL}/api/rec/processed`);
		const match = call.match(/--on-processed-token (\S+)/);
		expect(match?.[1]?.length).toBeGreaterThan(20);
	});

	it("rejects processed callbacks with missing or wrong bearer tokens", async () => {
		const ps = new FakePs();
		const dispatched: unknown[] = [];
		const rec = new Rec(ps, {
			localOrigin: () => LOCAL,
			dispatchConversation: async (...args) => {
				dispatched.push(args);
			},
		});
		rec.open({
			name: "clip-1",
			url: "about:blank",
			docker: [],
			tails: [],
			autoSend: { enabled: true, agent: null },
		});

		const missing = await rec.processed(
			new Request(`${LOCAL}/api/rec/processed`, {
				method: "POST",
				body: JSON.stringify({ name: "clip-1", dir: "/tmp/clip-1" }),
			}),
		);
		expect(missing.status).toBe(401);

		const wrong = await rec.processed(
			new Request(`${LOCAL}/api/rec/processed`, {
				method: "POST",
				headers: { authorization: "Bearer wrong-token" },
				body: JSON.stringify({ name: "clip-1", dir: "/tmp/clip-1" }),
			}),
		);
		expect(wrong.status).toBe(401);
		expect(dispatched).toEqual([]);
	});

	it("dispatches an Autopick or chosen-agent conversation once per clip and stays sticky across clips", async () => {
		const ps = new FakePs();
		ps.setCaptureOutput(JSON.stringify({ running: false }), "");
		const dispatched: {
			project: string;
			agent: unknown;
			prompt: string;
		}[] = [];
		const rec = new Rec(ps, {
			localOrigin: () => LOCAL,
			dispatchConversation: async (project, agent, prompt) => {
				dispatched.push({ project, agent, prompt });
			},
		});

		// Default is unchecked.
		expect(rec.autoSendState().enabled).toBe(false);
		expect(rec.autoSendState().agent).toBeNull();

		await rec.start(
			new Request(`${LOCAL}/api/rec/open?project=shop`, {
				method: "POST",
				body: JSON.stringify({
					name: "clip-1",
					url: "about:blank",
					docker: [],
					tails: [],
					autoSend: { enabled: true, agent: null },
				}),
			}),
		);

		const call = ps.getCalls().find((each) => each.startsWith("rec record"));
		const token = call?.match(/--on-processed-token (\S+)/)?.[1] ?? "";
		expect(token).not.toBe("");

		const postProcessed = (name: string) =>
			rec.processed(
				new Request(`${LOCAL}/api/rec/processed`, {
					method: "POST",
					headers: { authorization: `Bearer ${token}` },
					body: JSON.stringify({ name, dir: `/tmp/${name}` }),
				}),
			);

		// First clip dispatches via Autopick (null) with the read-only review prompt.
		const first = await postProcessed("clip-1");
		expect(first.status).toBe(200);
		expect(await first.json()).toEqual({ dispatched: true });
		expect(dispatched).toEqual([
			{ project: "shop", agent: null, prompt: recPrompt("clip-1") },
		]);

		// Duplicate callback for the same clip is deduplicated.
		const dup = await postProcessed("clip-1");
		expect(dup.status).toBe(200);
		expect(await dup.json()).toEqual({ dispatched: false });
		expect(dispatched).toHaveLength(1);

		// Auto-send stays sticky (enabled) for a second clip in the same launch,
		// and switching to a specific agent/model/effort takes effect immediately.
		expect(rec.autoSendState().enabled).toBe(true);
		const picked = { agent: "claude", model: "sonnet", effort: "high" };
		const updated = await rec.setAutoSend(
			new Request(`${LOCAL}/api/rec/auto-send?project=shop`, {
				method: "PUT",
				body: JSON.stringify({ agent: picked }),
			}),
		);
		expect(updated.status).toBe(200);

		const second = await postProcessed("clip-2");
		expect(second.status).toBe(200);
		expect(await second.json()).toEqual({ dispatched: true });
		expect(dispatched).toHaveLength(2);
		expect(dispatched[1]).toEqual({
			project: "shop",
			agent: picked,
			prompt: recPrompt("clip-2"),
		});
	});

	it("skips dispatch when cancelled for a processing clip or when unchecked", async () => {
		const ps = new FakePs();
		const dispatched: string[] = [];
		const rec = new Rec(ps, {
			localOrigin: () => LOCAL,
			dispatchConversation: async (_project, _agent, prompt) => {
				dispatched.push(prompt);
			},
		});
		rec.open({
			name: "clip-1",
			url: "about:blank",
			docker: [],
			tails: [],
			autoSend: { enabled: true, agent: null },
		});
		const token =
			ps.getCalls()[0]?.match(/--on-processed-token (\S+)/)?.[1] ?? "";

		const cancelled = await rec.cancelAutoSend(
			new Request(`${LOCAL}/api/rec/auto-send/cancel`, {
				method: "POST",
				body: JSON.stringify({ name: "clip-1" }),
			}),
		);
		expect(cancelled.status).toBe(200);
		expect((await cancelled.json()).cancelled).toEqual(["clip-1"]);

		const res = await rec.processed(
			new Request(`${LOCAL}/api/rec/processed`, {
				method: "POST",
				headers: { authorization: `Bearer ${token}` },
				body: JSON.stringify({ name: "clip-1", dir: "/tmp/clip-1" }),
			}),
		);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ dispatched: false });
		expect(dispatched).toEqual([]);

		// Unchecking disables dispatch for subsequent clips too.
		await rec.setAutoSend(
			new Request(`${LOCAL}/api/rec/auto-send`, {
				method: "PUT",
				body: JSON.stringify({ enabled: false }),
			}),
		);
		const res2 = await rec.processed(
			new Request(`${LOCAL}/api/rec/processed`, {
				method: "POST",
				headers: { authorization: `Bearer ${token}` },
				body: JSON.stringify({ name: "clip-2", dir: "/tmp/clip-2" }),
			}),
		);
		expect(await res2.json()).toEqual({ dispatched: false });
		expect(dispatched).toEqual([]);
	});

	it("reads store policy from rec sessions list --json", async () => {
		const ps = new FakePs();
		const policy = "At 10 GB, rec deletes the oldest sessions first.";
		ps.setCaptureOutput(
			JSON.stringify({
				sessions: [],
				totalSize: 0,
				limit: 10_000_000_000,
				policy,
			}),
			"",
		);

		const listed = await new Rec(ps).sessions();

		expect(listed?.policy).toBe(policy);
	});

	it("reads structured entries including typed remarks, commandLogs, timelineText, and video from rec sessions show --json", async () => {
		const ps = new FakePs();
		ps.setCaptureOutput(
			JSON.stringify({
				name: "brave-otter",
				folder: "/nonexistent/brave-otter",
				startedAt: 1_700_000_000_000,
				length: 12,
				size: 4096,
				moments: 0,
				momentList: [],
				timeline: "/nonexistent/brave-otter/timeline.md",
				timelineText: "- 00:01.0 typed remark: button does nothing\n",
				entries: [
					{
						at: 1,
						kind: "remark",
						by: "person",
						text: "button does nothing",
						error: false,
					},
					{
						at: 2,
						kind: "snapshot",
						text: "page structure (click) -> frames/001.json",
						error: false,
					},
					{
						at: 3,
						kind: "console",
						text: "TypeError: boom",
						source: "console.log",
						error: true,
					},
				],
				stills: ["/nonexistent/brave-otter/frames/001.jpg"],
				logs: ["/nonexistent/brave-otter/logs/console.log"],
				commandLogs: [
					{
						name: "api",
						command: "bin/logs api",
						zone: "local",
						since: 1_699_999_940_000,
						until: 1_700_000_042_000,
						cwd: "/repo",
						file: "logs/api.log",
						status: "failed",
						note: "token expired",
						retry: "rec logs fetch brave-otter --source api",
					},
				],
				video: {
					path: "/nonexistent/brave-otter/recording.webm",
					mimeType: "video/webm",
					width: 1280,
					height: 720,
				},
			}),
			"",
		);

		const detail = await new Rec(ps).session("brave-otter");

		expect(ps.getCalls()).toEqual(["rec sessions show brave-otter --json"]);
		expect(detail).toMatchObject({
			name: "brave-otter",
			timeline: "- 00:01.0 typed remark: button does nothing\n",
			stills: ["001.jpg"],
			logs: ["console.log"],
			video: true,
			entries: [
				{
					at: 1,
					kind: "remark",
					by: "person",
					text: "button does nothing",
					error: false,
				},
				{
					at: 2,
					kind: "snapshot",
					text: "page structure (click) -> frames/001.json",
					error: false,
				},
				{
					at: 3,
					kind: "console",
					text: "TypeError: boom",
					source: "console.log",
					error: true,
				},
			],
			commandLogs: [
				{
					name: "api",
					status: "failed",
					note: "token expired",
					retry: "rec logs fetch brave-otter --source api",
				},
			],
		});
	});

	it("returns 404 from video and file handlers when rec lists no matching file", async () => {
		const ps = new FakePs();
		ps.setCaptureOutput(
			JSON.stringify({
				name: "brave-otter",
				folder: "/nonexistent/brave-otter",
				startedAt: 1_700_000_000_000,
				length: 12,
				size: 4096,
				moments: 0,
				momentList: [],
				entries: [],
				stills: ["/nonexistent/brave-otter/frames/001.jpg"],
				logs: ["/nonexistent/brave-otter/logs/console.log"],
			}),
			"",
		);
		const rec = new Rec(ps);

		const videoRes = await rec.video(
			new Request(`${LOCAL}/api/rec/sessions/brave-otter/video`),
		);
		expect(videoRes.status).toBe(404);

		const unlistedStill = await rec.file(
			new Request(`${LOCAL}/api/rec/sessions/brave-otter/still/other.jpg`),
		);
		expect(unlistedStill.status).toBe(404);
	});
});
