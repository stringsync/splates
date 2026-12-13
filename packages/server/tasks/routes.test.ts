import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { OpenPortProvider } from "core/system";
import { FakeAgent } from "../agents/testing";
import { Conversations } from "../conversations";
import { dev, serving } from "../server/testing";
import { Testing } from "../testing";
import { add } from "./add";
import type { FileDiff } from "./diff";
import { remove } from "./remove";

const FAKE_AGENT = { id: "fake", name: "Fake", argv: ["fake-acp"] };

describe("dev tasks", () => {
	let deps: Testing;

	beforeEach(async () => {
		deps = await Testing.open();
	});

	afterEach(() => deps.disposeAsync());

	it("serves a file a queued task holds, and nothing else", async () => {
		await add(deps, "alpha");
		const tree = (await deps.service.find("alpha")).path;
		await deps.fs.writeBytes(`${tree}/page.png`, new Uint8Array([7]));
		const queued = await deps.tasks.add("look", null, {
			files: [
				{ name: "shot.png", bytes: new Uint8Array([8]) },
				{ name: "trace.log", bytes: new Uint8Array([9]) },
			],
		});

		await serving(deps, async (_snapshot, port) => {
			const file = (path: string) =>
				fetch(
					`http://127.0.0.1:${port}/api/file?${new URLSearchParams({ path })}`,
				);

			const shown = await file(queued.files[0] ?? "");
			expect(shown.status).toBe(200);
			expect(shown.headers.get("content-type")).toBe("image/png");
			expect(new Uint8Array(await shown.arrayBuffer())).toEqual(
				new Uint8Array([8]),
			);
			const stored = await file(queued.files[1] ?? "");
			expect(stored.status).toBe(200);
			expect(stored.headers.get("content-disposition")).toBe("attachment");
			expect((await file(`${tree}/page.png`)).status).toBe(404);
			expect((await file(`${deps.tasks.dir}/1/../../../config`)).status).toBe(
				404,
			);
		});
	});

	it("opens a task's file in the editor inside its worktree", async () => {
		await add(deps, "alpha");
		const tree = (await deps.service.find("alpha")).path;
		const bin = `${deps.root}-bin`;
		await deps.fs.mkdir(bin);
		await deps.fs.write(
			`${bin}/zed`,
			`#!/bin/sh\necho "$@" > "${bin}/opened"\n`,
		);
		await deps.fs.chmod(`${bin}/zed`, 0o755);
		deps.proc.env.PATH = `${bin}:${deps.proc.env.PATH ?? ""}`;

		await serving(deps, async (_snapshot, port) => {
			const open = (body: unknown) =>
				fetch(`http://127.0.0.1:${port}/api/open`, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						origin: `http://127.0.0.1:${port}`,
					},
					body: JSON.stringify(body),
				});

			const opened = await open({
				editor: "zed",
				path: `${tree}/README.md`,
				line: 3,
			});
			expect(opened.status).toBe(204);
			expect((await deps.fs.read(`${bin}/opened`)).trim()).toBe(
				`${tree} ${tree}/README.md:3`,
			);
			expect(
				(await open({ editor: "zed", path: "/etc/passwd", line: null })).status,
			).toBe(404);
			expect(
				(await open({ editor: "vim", path: `${tree}/README.md` })).status,
			).toBe(400);
		});
	});

	it("serves a file a conversation holds for a task, but not its log or artifacts", async () => {
		await add(deps, "alpha");
		const dir = deps.storage.locate("conversations");
		await deps.storage.log("conversations/c1.jsonl").append({ kind: "read" });
		const [shot = ""] = await deps.service
			.attached("c1", "alpha")
			.store([{ name: "shot.png", bytes: new Uint8Array([5]) }]);
		await deps.storage
			.collection("conversations/c1/artifacts")
			.writeBytes("a.png", new Uint8Array([6]));
		await deps.storage.materialize("conversations/c1/artifacts/a.png");

		await serving(deps, async (_snapshot, port) => {
			const file = (path: string) =>
				fetch(
					`http://127.0.0.1:${port}/api/file?${new URLSearchParams({ path })}`,
				);

			expect((await file(shot)).status).toBe(200);
			expect((await file(`${dir}/c1.jsonl`)).status).toBe(404);
			expect((await file(`${dir}/c1/artifacts/a.png`)).status).toBe(404);
		});
	});

	it("serves a file kept with a finished task, but not its record", async () => {
		await add(deps, "alpha");
		const [shot = ""] = await deps.service
			.attached("c1", "alpha")
			.store([{ name: "shot.png", bytes: new Uint8Array([7]) }]);
		await deps.fs.write(
			`${(await deps.service.find("alpha")).path}/SPLATES.md`,
			`![shot](${shot})`,
		);
		await remove(deps, "alpha");
		const kept = `${deps.storage.locate("finished")}/${(await deps.service.finished.list())[0]?.key}`;

		await serving(deps, async (_snapshot, port) => {
			const file = (path: string) =>
				fetch(
					`http://127.0.0.1:${port}/api/file?${new URLSearchParams({ path })}`,
				);

			const served = await file(`${kept}/${shot.split("/").at(-1)}`);
			expect(new Uint8Array(await served.arrayBuffer())).toEqual(
				new Uint8Array([7]),
			);
			expect((await file(`${kept}.md`)).status).toBe(404);
			expect((await file(`${kept}/../../config.json`)).status).toBe(404);
		});
	});

	it("auto-captures local SPLATES.md media in active snapshots and finished records while keeping /api/file restricted", async () => {
		const png = new Uint8Array([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 42,
		]);
		const svg = new TextEncoder().encode(
			'<svg xmlns="http://www.w3.org/2000/svg"/>',
		);
		await add(deps, "alpha");
		const tree = (await deps.service.find("alpha")).path;
		const outside = `${deps.root}-outside.png`;
		const fake = `${deps.root}-fake.png`;
		await deps.fs.writeBytes(outside, png);
		await deps.fs.writeBytes(fake, new TextEncoder().encode("secret text"));
		await deps.fs.mkdir(`${tree}/shots`);
		await deps.fs.writeBytes(`${tree}/shots/rel.svg`, svg);
		await deps.fs.write(
			`${tree}/SPLATES.md`,
			`# alpha\n\n## After\n\n![out](${outside})\n![rel](./shots/rel.svg)\n![fake](${fake})\n`,
		);

		await serving(deps, async (snapshot, port) => {
			const file = (path: string) =>
				fetch(
					`http://127.0.0.1:${port}/api/file?${new URLSearchParams({ path })}`,
				);
			const plan =
				(await snapshot()).tasks.find((each) => each.task === "alpha")?.plan ??
				"";
			const outCaptured = /!\[out\]\(([^)]+)\)/.exec(plan)?.[1] ?? "";
			const relCaptured = /!\[rel\]\(([^)]+)\)/.exec(plan)?.[1] ?? "";
			expect(deps.service.owns(outCaptured)).toBe(true);
			expect(deps.service.owns(relCaptured)).toBe(true);
			expect(plan).toContain(`![fake](${fake})`);

			expect((await file(outside)).status).toBe(404);
			expect((await file(fake)).status).toBe(404);
			const servedOut = await file(outCaptured);
			expect(servedOut.status).toBe(200);
			expect(new Uint8Array(await servedOut.arrayBuffer())).toEqual(png);
			const servedRel = await file(relCaptured);
			expect(servedRel.status).toBe(200);
			expect(new Uint8Array(await servedRel.arrayBuffer())).toEqual(svg);
		});

		await remove(deps, "alpha");
		const [done] = await deps.service.finished.list();
		const finishedPlan =
			(await deps.service.finished.read(done?.key ?? ""))?.plan ?? "";
		const finishedOut = /!\[out\]\(([^)]+)\)/.exec(finishedPlan)?.[1] ?? "";
		const finishedRel = /!\[rel\]\(([^)]+)\)/.exec(finishedPlan)?.[1] ?? "";
		expect(deps.service.finished.owns(finishedOut)).toBe(true);
		expect(deps.service.finished.owns(finishedRel)).toBe(true);
		expect(finishedPlan).toContain(`![fake](${fake})`);
		expect(await deps.fs.readBytes(finishedOut)).toEqual(png);
		expect(await deps.fs.readBytes(finishedRel)).toEqual(svg);
		await deps.fs.rm(outside);
		await deps.fs.rm(fake);
	});

	it("serves an original queued image URL after its task ends", async () => {
		const queued = await deps.tasks.add("look", null, {
			files: [{ name: "before.jpg", bytes: new Uint8Array([7, 8]) }],
		});
		const [shot = ""] = queued.files;
		await add(deps, "alpha", { tasks: [queued.id] });
		await deps.fs.write(
			`${(await deps.service.find("alpha")).path}/SPLATES.md`,
			`## Before\n\n![before](${shot})`,
		);
		await remove(deps, "alpha");
		expect(await deps.fs.exists(shot)).toBe(false);

		await serving(deps, async (_snapshot, port) => {
			const file = (path: string) =>
				fetch(
					`http://127.0.0.1:${port}/api/file?${new URLSearchParams({ path })}`,
				);
			const response = await file(shot);
			expect(response.status).toBe(200);
			expect(response.headers.get("content-type")).toBe("image/jpeg");
			expect(new Uint8Array(await response.arrayBuffer())).toEqual(
				new Uint8Array([7, 8]),
			);
			expect(
				(await file(shot.replace(`/${queued.id}/`, `/${queued.id + 1}/`)))
					.status,
			).toBe(404);
			expect((await file(shot.replace(".jpg", ".missing"))).status).toBe(404);
		});
	});

	it("serves a file a task holds in parts, but never its record", async () => {
		await add(deps, "alpha");
		const [clip = ""] =
			(await (
				await deps.service.files("alpha")
			)?.store([{ name: "run.webm", bytes: new Uint8Array([1, 2, 3, 4]) }])) ??
			[];

		await serving(deps, async (_snapshot, port) => {
			const file = (path: string, headers = {}) =>
				fetch(
					`http://127.0.0.1:${port}/api/file?${new URLSearchParams({ path })}`,
					{ headers },
				);

			const whole = await file(clip);
			expect(whole.status).toBe(200);
			expect(whole.headers.get("content-type")).toBe("video/webm");
			const part = await file(clip, { range: "bytes=1-2" });
			expect(part.status).toBe(206);
			expect(part.headers.get("content-range")).toBe("bytes 1-2/4");
			expect(new Uint8Array(await part.arrayBuffer())).toEqual(
				new Uint8Array([2, 3]),
			);
			const tail = await file(clip, { range: "bytes=-1" });
			expect(new Uint8Array(await tail.arrayBuffer())).toEqual(
				new Uint8Array([4]),
			);
			expect(
				(await file(deps.storage.locate(await deps.recordOf("alpha")))).status,
			).toBe(404);
		});
	});

	it("lists the paths a task's tree holds, for pointing an agent at one", async () => {
		await add(deps, "alpha");
		const tree = (await deps.service.find("alpha")).path;
		await deps.fs.mkdir(`${tree}/src/lib`);
		await deps.commit(tree, "src/lib/a.ts", "a\n", "add a");
		await deps.fs.write(`${tree}/src/new.ts`, "new\n");
		await deps.fs.write(`${tree}/.gitignore`, "*.log\n");
		await deps.fs.write(`${tree}/debug.log`, "noise\n");

		await serving(deps, async (_snapshot, port) => {
			const paths = (task: string) =>
				fetch(
					`http://127.0.0.1:${port}/api/paths?${new URLSearchParams({ task })}`,
				);

			const listed = (await (await paths("alpha")).json()) as string[];
			expect(listed).toContain("src/");
			expect(listed).toContain("src/lib/");
			expect(listed).toContain("src/lib/a.ts");
			// New but not ignored, so an agent may well want pointing at it.
			expect(listed).toContain("src/new.ts");
			expect(listed).not.toContain("debug.log");
			// The main tree, where trunk is, has none of the task's work.
			expect((await (await paths("")).json()) as string[]).not.toContain(
				"src/lib/a.ts",
			);
			expect((await paths("nope")).status).toBe(404);
		});
	});

	it("serves a task's diff against its base, its uncommitted edits too", async () => {
		await add(deps, "alpha");
		const tree = (await deps.service.find("alpha")).path;
		await deps.commit(tree, "a.ts", "a\n", "add a");
		await deps.fs.write(`${tree}/a.ts`, "a\nb\n");
		await deps.fs.write(`${tree}/b.ts`, "b\n");

		await serving(deps, async (_snapshot, port) => {
			const diff = (task: string) =>
				fetch(`http://127.0.0.1:${port}/api/tasks/${task}/diff`);

			const files = (await (await diff("alpha")).json()) as FileDiff[];
			expect(
				files.map(({ path, added, uncommitted }) => [path, added, uncommitted]),
			).toEqual([
				["a.ts", 2, true],
				["b.ts", 1, true],
			]);
			expect((await diff("nope")).status).toBe(404);
		});
	});

	it("grants a task out of merge attempts another round, and only one out of them", async () => {
		await add(deps, "alpha");
		await add(deps, "beta");
		await (await deps.service.find("alpha")).save({
			mergeAttempts: deps.config.mergeRetryCount,
		});

		await serving(deps, async (_snapshot, port) => {
			const retry = (task: string) =>
				fetch(`http://127.0.0.1:${port}/api/tasks/${task}/retry`, {
					method: "POST",
					headers: { origin: `http://127.0.0.1:${port}` },
				});

			expect((await retry("alpha")).status).toBe(200);
			expect((await deps.service.find("alpha")).state).toMatchObject({
				status: "working",
				mergeAttempts: 0,
			});
			expect(await (await retry("beta")).json()).toMatchObject({
				reason: "usage",
			});
			expect((await retry("nope")).status).toBe(404);
		});
	});

	it("reads archived finished tasks by key or task name through /api/finished/:key", async () => {
		const endedAt = "2026-09-01T00:00:00.000Z";
		const key = `12-${Date.parse(endedAt)}`;
		await deps.service.finished.record({
			id: 12,
			task: "archived-work",
			subject: "older work",
			ended: "merged",
			reason: null,
			base: "main",
			commit: "beef999",
			startedAt: "2026-08-31T00:00:00.000Z",
			endedAt,
			conversation: null,
			took: [],
			plan: "# archived-work\n\n## After\n\nStill readable.\n",
		});
		await deps.service.finished.sweep({
			now: Date.parse("2026-12-01T00:00:00.000Z"),
		});

		await serving(deps, async (_snapshot, port) => {
			const byKey = await fetch(`http://127.0.0.1:${port}/api/finished/${key}`);
			const byName = await fetch(
				`http://127.0.0.1:${port}/api/finished/archived-work`,
			);
			const missing = await fetch(
				`http://127.0.0.1:${port}/api/finished/no-such-task`,
			);

			expect(byKey.status).toBe(200);
			expect(await byKey.json()).toMatchObject({
				key,
				task: "archived-work",
				commit: "beef999",
			});
			expect(byName.status).toBe(200);
			expect(await byName.json()).toMatchObject({
				key,
				task: "archived-work",
				commit: "beef999",
			});
			expect(missing.status).toBe(404);
		});
	});

	it("defers a started task via POST /api/tasks/:task/defer, stopping its conversation, keeping notes, and archiving when requested", async () => {
		const boardTask = await deps.tasks.add("Retry on 413", null, {
			text: "Keep original board notes.",
		});
		await add(deps, "alpha", { tasks: [boardTask.id] });
		const tree = (await deps.service.find("alpha")).path;
		const agent = new FakeAgent();
		const conversations = new Conversations(
			`${deps.dir}/conversations`,
			[FAKE_AGENT],
			{
				storage: deps.storage.within("conversations"),
				launch: agent.launch,
			},
		);
		const server = await dev(deps, {
			ports: OpenPortProvider.any(),
			conversations: () => conversations,
		});

		try {
			const origin = `http://127.0.0.1:${server.port}`;
			const created = await fetch(`${origin}/api/conversations`, {
				method: "POST",
				headers: { "content-type": "application/json", origin },
				body: JSON.stringify({ agent: "fake", task: "alpha" }),
			});
			expect(created.status).toBe(200);
			const conv = (await created.json()) as { id: string };

			const bad = await fetch(`${origin}/api/tasks/alpha/defer`, {
				method: "POST",
				headers: { "content-type": "application/json", origin },
				body: JSON.stringify({ destination: "invalid" }),
			});
			expect(bad.status).toBe(400);

			const response = await fetch(`${origin}/api/tasks/alpha/defer`, {
				method: "POST",
				headers: { "content-type": "application/json", origin },
				body: JSON.stringify({
					destination: "queue",
					conversation: conv.id,
					why: "Pause for now.",
					archive: true,
				}),
			});
			expect(response.status).toBe(200);
			// Queue had nothing else waiting, so it falls back to the board.
			expect(await response.json()).toEqual({
				task: "alpha",
				destination: "board",
				fallback: true,
				released: [{ id: boardTask.id, subject: "Retry on 413" }],
			});

			expect(await deps.fs.exists(tree)).toBe(false);
			const saved = (await deps.tasks.find(boardTask.id)).state;
			expect(saved).toMatchObject({
				stage: "available",
				takenBy: null,
				text: "Keep original board notes.",
				deferred: {
					why: "Pause for now.",
					task: "alpha",
					conversation: conv.id,
					destination: "board",
					fallback: true,
				},
			});

			const updated = (await conversations.find(conv.id)).state;
			expect(updated.task).toBeNull();
			expect(updated.archived).toBe(true);
		} finally {
			await server.disposeAsync();
		}
	});

	it("serves audio and m4v/mkv media with proper MIME types and Range support, and gates POST /api/file/reveal to local hosts", async () => {
		await add(deps, "alpha");
		const [mp3Path = "", mkvPath = ""] = await deps.service
			.attached("c1", "alpha")
			.store([
				{
					name: "voice.mp3",
					bytes: new Uint8Array([0x49, 0x44, 0x33, 1, 2, 3, 4, 5]),
				},
				{
					name: "clip.mkv",
					bytes: new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 9, 8]),
				},
			]);

		const bin = `${deps.root}-reveal-bin`;
		await deps.fs.mkdir(bin);
		const cmdName =
			deps.ps.platform === "darwin"
				? "open"
				: deps.ps.platform === "win32"
					? "explorer"
					: "xdg-open";
		await deps.fs.write(
			`${bin}/${cmdName}`,
			`#!/bin/sh\necho "$@" > "${bin}/revealed"\n`,
		);
		await deps.fs.chmod(`${bin}/${cmdName}`, 0o755);
		deps.proc.env.PATH = `${bin}:${deps.proc.env.PATH ?? ""}`;

		const server = await dev(deps, {
			ports: OpenPortProvider.any(),
			hosts: ["remote.example"],
		});
		const port = server.port;
		try {
			const audioRes = await fetch(
				`http://127.0.0.1:${port}/api/file?${new URLSearchParams({ path: mp3Path })}`,
				{ headers: { range: "bytes=0-3" } },
			);
			expect(audioRes.status).toBe(206);
			expect(audioRes.headers.get("content-type")).toBe("audio/mpeg");
			expect(audioRes.headers.get("accept-ranges")).toBe("bytes");
			expect(audioRes.headers.get("content-range")).toBe("bytes 0-3/8");

			const mkvRes = await fetch(
				`http://127.0.0.1:${port}/api/file?${new URLSearchParams({ path: mkvPath })}`,
			);
			expect(mkvRes.status).toBe(200);
			expect(mkvRes.headers.get("content-type")).toBe("video/x-matroska");

			const localSnap = (await (
				await fetch(`http://127.0.0.1:${port}/api/snapshot`)
			).json()) as { local?: boolean; platform?: string };
			expect(localSnap.local).toBe(true);
			expect(localSnap.platform).toBe(deps.ps.platform);

			const remoteSnap = (await (
				await fetch(`http://127.0.0.1:${port}/api/snapshot`, {
					headers: { host: `remote.example:${port}` },
				})
			).json()) as { local?: boolean };
			expect(remoteSnap.local).toBe(false);

			const revealed = await fetch(`http://127.0.0.1:${port}/api/file/reveal`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					origin: `http://127.0.0.1:${port}`,
				},
				body: JSON.stringify({ path: mp3Path }),
			});
			expect(revealed.status).toBe(204);
			expect(await deps.fs.read(`${bin}/revealed`)).toContain(
				deps.ps.platform === "linux"
					? mp3Path.slice(0, mp3Path.lastIndexOf("/"))
					: mp3Path,
			);

			const unowned = await fetch(`http://127.0.0.1:${port}/api/file/reveal`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					origin: `http://127.0.0.1:${port}`,
				},
				body: JSON.stringify({ path: "/etc/passwd" }),
			});
			expect(unowned.status).toBe(404);

			// Remote host is strictly refused even when listed in --allow-hosts.
			const remoteReveal = await fetch(
				`http://127.0.0.1:${port}/api/file/reveal`,
				{
					method: "POST",
					headers: {
						host: `remote.example:${port}`,
						origin: `http://remote.example:${port}`,
						"content-type": "application/json",
					},
					body: JSON.stringify({ path: mp3Path }),
				},
			);
			expect(remoteReveal.status).toBe(403);
		} finally {
			await server.disposeAsync();
		}
	});
});
