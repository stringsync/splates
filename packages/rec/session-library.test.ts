import { expect, test } from "bun:test";
import { FakeFs } from "core/system/testing";
import { SessionLibrary } from "./session-library";
import { SESSION_STORE_POLICY } from "./session-store";

test("lists newest first with sizes, length, limit and store policy", async () => {
	const { lib } = await library();
	const list = await lib.list();
	expect(list.sessions.map((item) => item.name)).toEqual([
		"calm-jade-fox",
		"brave-copper-otter",
	]);
	expect(list.sessions[1]?.length).toBe(5);
	expect(list.sessions[1]?.topSaid).toBe("the checkout button does nothing");
	expect(list.limit).toBe(100);
	expect(list.policy).toBe(SESSION_STORE_POLICY);
	expect(list.totalSize).toBe(
		list.sessions.reduce((sum, item) => sum + item.size, 0),
	);
});

test("shows stills, logs and the timeline, and finds a session by name or folder", async () => {
	const { lib } = await library();
	const detail = await lib.show("brave-copper-otter");
	expect(detail.stills).toEqual([
		"/h/.rec/sessions/2026-01-01/frames/0001-click.jpg",
	]);
	expect(detail.logs).toEqual(["/h/.rec/sessions/2026-01-01/console.log"]);
	expect(detail.timeline).toBe("/h/.rec/sessions/2026-01-01/timeline.md");
	expect(await lib.path("2026-01-01")).toBe("/h/.rec/sessions/2026-01-01");
	expect(lib.path("nope")).rejects.toThrow("No session named nope");
});

test("renames the display name only, refusing a name in use", async () => {
	const { lib, fs } = await library();
	expect(lib.rename("brave-copper-otter", "calm-jade-fox")).rejects.toThrow(
		"in use",
	);
	expect(lib.rename("brave-copper-otter", "Bad Name")).rejects.toThrow();
	await lib.rename("brave-copper-otter", "quiet-azure-wren");
	expect(await lib.path("quiet-azure-wren")).toBe(
		"/h/.rec/sessions/2026-01-01",
	);
	expect(await fs.exists("/h/.rec/sessions/2026-01-01")).toBe(true);
});

test("deletes one session and leaves the rest", async () => {
	const { lib, fs } = await library();
	await lib.delete("calm-jade-fox");
	expect(await fs.exists("/h/.rec/sessions/2026-01-02")).toBe(false);
	expect(await fs.exists("/h/.rec/sessions/2026-01-01")).toBe(true);
});

test("searches names and spoken lines", async () => {
	const { lib } = await library();
	expect(await lib.search("CHECKOUT")).toEqual([
		{
			name: "brave-copper-otter",
			in: "said",
			snippet: "the checkout button does nothing",
		},
	]);
	expect((await lib.search("jade")).map((match) => match.name)).toEqual([
		"calm-jade-fox",
	]);
	expect(await lib.search("zzz")).toEqual([]);
});

test("finds sessions an earlier rec saved but never processed, oldest first, and shows which are pending", async () => {
	const { lib, fs } = await library();
	expect(await lib.unprocessed()).toEqual([]);
	const pending = "/h/.rec/sessions/2026-01-03";
	await fs.mkdir(pending, { recursive: true });
	await fs.write(
		`${pending}/manifest.json`,
		JSON.stringify({
			name: "merry-golden-otter",
			startedAt: 3000,
			stoppedAt: 4000,
			processing: { status: "pending" },
			files: { recording: "recording.webm" },
		}),
	);
	const cutOff = "/h/.rec/sessions/2025-12-31";
	await fs.mkdir(`${cutOff}/.audio`, { recursive: true });
	await fs.write(
		`${cutOff}/manifest.json`,
		JSON.stringify({
			name: "old-cut-off",
			startedAt: 500,
			stoppedAt: 900,
			files: { recording: "recording.webm" },
		}),
	);
	const failed = "/h/.rec/sessions/2026-01-04";
	await fs.mkdir(failed, { recursive: true });
	await fs.write(
		`${failed}/manifest.json`,
		JSON.stringify({
			name: "bad-key",
			startedAt: 5000,
			stoppedAt: 6000,
			processing: { status: "failed", reason: "401", retry: "rec transcribe" },
			files: { recording: "recording.webm" },
		}),
	);
	expect(await lib.unprocessed()).toEqual([
		{ dir: cutOff, name: "old-cut-off" },
		{ dir: pending, name: "merry-golden-otter" },
	]);
	expect((await lib.show("merry-golden-otter")).processing).toEqual({
		status: "pending",
	});
	expect((await lib.show("brave-copper-otter")).processing).toBeUndefined();
});

test("shows structured timeline entries including typed remarks, commandLogs, and video metadata", async () => {
	const fs = new FakeFs();
	const dir = "/h/.rec/sessions/2026-01-05";
	const startedAt = Date.parse("2026-01-05T00:00:00.000Z");
	await fs.mkdir(`${dir}/frames`, { recursive: true });
	await fs.mkdir(`${dir}/logs`, { recursive: true });
	await fs.write(`${dir}/recording.webm`, "webm-bytes");
	await fs.write(`${dir}/frames/0001-click.jpg`, "x");
	await fs.write(
		`${dir}/manifest.json`,
		JSON.stringify({
			version: 1,
			name: "bright-amber-finch",
			startedAt,
			stoppedAt: startedAt + 10_000,
			sources: [],
			video: {
				mimeType: "video/webm;codecs=vp9,opus",
				width: 1280,
				height: 720,
			},
			commandLogs: [
				{
					name: "api",
					command: "bin/api logs --since {since}",
					zone: "utc",
					since: startedAt - 60_000,
					until: startedAt + 40_000,
					cwd: "/repo",
					file: "logs/cmd-api.log",
					status: "failed",
					note: "api: exited 1",
					retry: 'rec logs fetch "/h/.rec/sessions/2026-01-05" --source api',
				},
			],
			files: {
				recording: "recording.webm",
				frames: "frames",
				timeline: "timeline.md",
				console: "logs/console.log",
				network: "logs/network.log",
				"cmd:api": "logs/cmd-api.log",
			},
		}),
	);
	await fs.write(
		`${dir}/transcript.json`,
		JSON.stringify({
			version: 1,
			model: "whisper-1",
			prompt: "",
			startedAt,
			text: "opening checkout",
			words: [],
			utterances: [
				{ start: 1.0, end: 2.0, text: "opening checkout", words: [] },
			],
		}),
	);
	await fs.write(
		`${dir}/events.jsonl`,
		[
			JSON.stringify({ at: startedAt + 500, type: "route", url: "/checkout" }),
			JSON.stringify({
				at: startedAt + 1500,
				type: "mark",
				by: "person",
				label: "button stayed disabled",
			}),
			JSON.stringify({
				at: startedAt + 2000,
				type: "mark",
				by: "agent",
				label: "clicked submit",
				still: "frames/0001-click.jpg",
			}),
			JSON.stringify({
				at: startedAt + 2500,
				type: "click",
				component: "SubmitButton",
				text: "Pay",
			}),
			JSON.stringify({
				at: startedAt + 3000,
				type: "snapshot",
				trigger: "click",
				structure: "snapshots/0001.json",
			}),
		].join("\n"),
	);
	await fs.write(
		`${dir}/logs/console.log`,
		[
			"2026-01-05T00:00:01.200Z ERROR TypeError: undefined",
			"2026-01-05T00:00:01.800Z EXCEPTION Uncaught Boom",
		].join("\n"),
	);
	await fs.write(
		`${dir}/logs/network.log`,
		"2026-01-05T00:00:02.200Z INFO  POST /api/pay 500 40ms\n",
	);
	await fs.write(
		`${dir}/logs/cmd-api.log`,
		"2026-01-05T00:00:02.800Z FATAL db connection lost\n",
	);
	await fs.write(
		`${dir}/timeline.md`,
		"# Timeline\n\n- 00:01.0 narration: opening checkout\n",
	);

	const lib = new SessionLibrary(fs, "/h/.rec/sessions", "/h/.rec");
	const detail = await lib.show("bright-amber-finch");

	expect(detail.timeline).toBe(`${dir}/timeline.md`);
	expect(detail.timelineText).toBe(
		"# Timeline\n\n- 00:01.0 narration: opening checkout\n",
	);
	expect(detail.video).toEqual({
		path: `${dir}/recording.webm`,
		mimeType: "video/webm;codecs=vp9,opus",
		width: 1280,
		height: 720,
	});
	expect(detail.commandLogs).toEqual([
		{
			name: "api",
			command: "bin/api logs --since {since}",
			zone: "utc",
			since: startedAt - 60_000,
			until: startedAt + 40_000,
			cwd: "/repo",
			file: "logs/cmd-api.log",
			status: "failed",
			note: "api: exited 1",
			retry: 'rec logs fetch "/h/.rec/sessions/2026-01-05" --source api',
		},
	]);
	expect(detail.entries).toEqual([
		{ at: 0.5, kind: "route", text: "/checkout", error: false },
		{ at: 1, kind: "said", text: "opening checkout", error: false },
		{
			at: 1.2,
			kind: "console",
			text: "TypeError: undefined",
			source: "console.log",
			error: true,
		},
		{
			at: 1.5,
			kind: "remark",
			by: "person",
			text: "button stayed disabled",
			error: false,
		},
		{
			at: 1.8,
			kind: "console",
			text: "Uncaught Boom",
			source: "console.log",
			error: true,
		},
		{
			at: 2,
			kind: "remark",
			by: "agent",
			text: "clicked submit -> frames/0001-click.jpg",
			error: false,
		},
		{
			at: 2.2,
			kind: "network",
			text: "POST /api/pay 500 40ms",
			source: "network.log",
			error: false,
		},
		{
			at: 2.5,
			kind: "pointer",
			text: 'click on <SubmitButton> "Pay"',
			error: false,
		},
		{
			at: 2.8,
			kind: "server",
			text: "db connection lost",
			source: "cmd-api.log",
			error: true,
		},
		{
			at: 3,
			kind: "snapshot",
			text: "page structure (click) -> snapshots/0001.json",
			error: false,
		},
	]);
});

test("falls back to parsing timeline.md including typed remarks when events.jsonl is absent", async () => {
	const fs = new FakeFs();
	const dir = "/h/.rec/sessions/2026-01-06";
	const startedAt = Date.parse("2026-01-06T00:00:00.000Z");
	await fs.mkdir(dir, { recursive: true });
	await fs.write(
		`${dir}/manifest.json`,
		JSON.stringify({
			version: 1,
			name: "quiet-slate-owl",
			startedAt,
			stoppedAt: startedAt + 5000,
			files: { timeline: "timeline.md" },
		}),
	);
	await fs.write(
		`${dir}/timeline.md`,
		[
			"# Timeline",
			"",
			"- 00:01.0 narration: spoken line",
			"- 00:02.0 typed remark: typed note from panel",
			"- 00:03.0 remark: agent note",
			"- 00:04.0 pointer route changed to /settings",
			"- 00:04.5 pointer click on Save",
			"- 00:05.0 see page structure (click) -> snapshots/0001.json",
			"- 00:05.0 see logs/console.log lines 1-2 (2 lines) in 00:00.0-00:10.0",
		].join("\n"),
	);

	const lib = new SessionLibrary(fs, "/h/.rec/sessions", "/h/.rec");
	const detail = await lib.show("quiet-slate-owl");
	expect(detail.video).toBeUndefined();
	expect(detail.commandLogs).toBeUndefined();
	expect(detail.entries).toEqual([
		{ at: 1, kind: "said", text: "spoken line", error: false },
		{
			at: 2,
			kind: "remark",
			by: "person",
			text: "typed note from panel",
			error: false,
		},
		{ at: 3, kind: "remark", by: "agent", text: "agent note", error: false },
		{ at: 4, kind: "route", text: "/settings", error: false },
		{ at: 4.5, kind: "pointer", text: "click on Save", error: false },
		{
			at: 5,
			kind: "snapshot",
			text: "page structure (click) -> snapshots/0001.json",
			error: false,
		},
	]);
});

async function seed(
	fs: FakeFs,
	folder: string,
	name: string,
	startedAt: number,
	said?: string,
) {
	const dir = `/h/.rec/sessions/${folder}`;
	await fs.mkdir(`${dir}/frames`, { recursive: true });
	await fs.write(`${dir}/frames/0001-click.jpg`, "x");
	await fs.write(
		`${dir}/manifest.json`,
		JSON.stringify({
			name,
			startedAt,
			stoppedAt: startedAt + 5000,
			files: {
				frames: "frames",
				timeline: "timeline.md",
				console: "console.log",
			},
		}),
	);
	if (said) {
		await fs.write(
			`${dir}/transcript.json`,
			JSON.stringify({
				utterances: [{ start: 0, end: 1, text: said, words: [] }],
			}),
		);
	}
}

async function library() {
	const fs = new FakeFs();
	await seed(
		fs,
		"2026-01-01",
		"brave-copper-otter",
		1000,
		"the checkout button does nothing",
	);
	await seed(fs, "2026-01-02", "calm-jade-fox", 2000);
	return {
		fs,
		lib: new SessionLibrary(fs, "/h/.rec/sessions", "/h/.rec", { limit: 100 }),
	};
}
