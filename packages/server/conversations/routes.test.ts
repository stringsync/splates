import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { OpenPortProvider } from "core/system";
import { FakeAgent, heard, say } from "../agents/testing";
import { DIAGRAM_REQUEST } from "../artifacts/testing";
import { dev, eventually, json, readUntil, serving } from "../server/testing";
import { add } from "../tasks";
import { Testing } from "../testing";
import { Conversations } from "./conversations";
import type { ConversationState } from "./state";

function get(port: number, path: string): Promise<Response> {
	return fetch(`http://127.0.0.1:${port}${path}`);
}

const AGENT = { id: "fake", name: "Fake", argv: ["fake-acp"] };

const ROSTERED = {
	id: "fake",
	name: "Fake",
	argv: ["fake-acp"],
	models: [
		{ id: "big", name: "Big", strengths: "hard problems", cost: "high" },
		{ id: "small", name: "Small", strengths: "quick edits", cost: "low" },
	],
};

describe("dev conversations", () => {
	let deps: Testing;
	let agent: FakeAgent;
	let conversations: Conversations;
	let server: Awaited<ReturnType<typeof dev>>;
	let port: number;
	let said: string[];

	beforeEach(async () => {
		deps = await Testing.open();
		agent = new FakeAgent();
		said = [];
		agent.turn = async (client, sessionId, text) => {
			said.push(text);
			await client.sessionUpdate({ sessionId, update: say("Hello ") });
			await client.sessionUpdate({ sessionId, update: say("there.") });
			return "end_turn";
		};
		conversations = new Conversations(`${deps.dir}/conversations`, [AGENT], {
			storage: deps.storage.within("conversations"),
			launch: agent.launch,
		});
		server = await dev(deps, {
			ports: OpenPortProvider.any(),
			hosts: ["repo.splates.example"],
			conversations: () => conversations,
		});
		({ port } = server);
	});

	afterEach(async () => {
		await server.disposeAsync();
		await deps.disposeAsync();
	});

	/** A conversation started through the page, with no task. */
	const opened = async () => {
		const id = await start(port, null);
		return { id, conversation: await conversations.find(id) };
	};

	/** Creates the `alpha` task worktree for routes that depend on one. */
	const withAlpha = async (): Promise<string> => {
		await add(deps, "alpha");
		return (await deps.service.find("alpha")).path;
	};

	it("says they are off unless asked for", async () => {
		await serving(deps, async (_, port) => {
			const response = await get(port, `/api/conversations`);

			expect(response.status).toBe(404);
			expect(await response.json()).toMatchObject({
				reason: "not_found",
				message: "conversations are off",
			});
		});
	});

	it("starts the agent of a task handed to one, in its tree", async () => {
		await add(deps, "delta", {
			dispatch: { agent: "fake", model: "Small", prompt: "Do the part." },
			agents: [ROSTERED],
		});
		await eventually(async () => said.length === 1, 2_000);
		const alpha = await deps.service.find("delta");
		const [started] = await conversations.list();

		expect(said).toEqual(["[SPLATES TASK delta]\n\nDo the part."]);
		expect(agent.launched.map((each) => each.cwd)).toEqual([alpha.path]);
		expect(agent.chosen).toEqual([{ configId: "model", value: "small" }]);
		expect(started?.state.task).toBe("delta");
		expect(alpha.state?.dispatch?.conversation).toBe(started?.id);
	});

	it("starts the agent of a task handed over while the server runs, with no page listening", async () => {
		await add(deps, "beta", {
			dispatch: { agent: "fake" },
			agents: [ROSTERED],
		});
		await eventually(async () => said.length === 1, 2_000);

		expect(said).toEqual(["[SPLATES TASK beta]"]);
	});

	it("starts each handed task once, however often the server starts, and waits for a tree still readying", async () => {
		await add(deps, "delta", {
			dispatch: { agent: "fake" },
			agents: [ROSTERED],
		});
		await eventually(async () => agent.launched.length === 1, 2_000);
		await server.disposeAsync();
		await add(deps, "gamma", {
			dispatch: { agent: "fake" },
			agents: [ROSTERED],
		});
		const gamma = await deps.service.find("gamma");
		await gamma.save({
			dispatch: { ...gamma.state?.dispatch, agent: "fake", pending: true },
			// The add that left it pending is still running.
			lease: {
				pid: deps.ps.pid,
				hostname: deps.ps.hostname,
				heartbeatAt: new Date().toISOString(),
			},
		});
		server = await dev(deps, {
			ports: OpenPortProvider.any(),
			conversations: () => conversations,
		});
		// Disposing waits for the startup dispatch pass to finish.
		await server.disposeAsync();

		expect(agent.launched).toHaveLength(1);
	});

	it("lists the sessions in a task's tree", async () => {
		const tree = await withAlpha();
		agent.held = [{ ...held, cwd: tree }];

		const listed = await get(port, "/api/conversations/sessions?task=alpha");

		expect(await listed.json()).toEqual([
			{
				agent: "fake",
				session: "cli-1",
				title: "From the CLI",
				updatedAt: null,
			},
		]);
	});

	it("brings a session of a task's tree in, with what was said in it", async () => {
		const tree = await withAlpha();
		agent.held = [{ ...held, cwd: tree }];

		const brought = await json(port, "/api/conversations/sessions", "POST", {
			agent: "fake",
			session: "cli-1",
			task: "alpha",
			title: "From the CLI",
		});
		const { id } = (await brought.json()) as { id: string };
		const conversation = await conversations.find(id);
		await eventually(async () => conversation.state.status === "idle", 2_000);

		expect(brought.status).toBe(200);
		expect(conversation.state).toMatchObject({
			task: "alpha",
			title: "From the CLI",
			messages: [
				{ role: "user", parts: [{ type: "text", text: "hello" }] },
				{ role: "agent", parts: [{ type: "text", text: "Hi." }] },
			],
		});
		expect(agent.launched.at(-1)?.cwd).toBe(tree);
	});

	it("starts one in a task's tree with its own id in the agent's env", async () => {
		const tree = await withAlpha();
		const listed = await (await get(port, "/api/conversations")).json();

		const id = await start(port, "alpha");

		expect(listed).toEqual({
			agents: [
				{ id: "fake", name: "Fake", models: [], settings: [], limits: [] },
			],
			conversations: [],
		});
		expect(agent.launched).toEqual([
			{
				argv: ["fake-acp"],
				cwd: tree,
				env: {
					SPLATES_CONVERSATION: id,
					EVALS_LIVE_DIR: expect.stringContaining(`/evals-live/${id}`),
					SPLATES_DEV: `http://127.0.0.1:${port}`,
				},
			},
		]);
	});

	it("starts each connection in summary and streams later metadata as deltas", async () => {
		const { id, conversation } = await opened();
		const events = await get(port, "/api/conversations/events");
		const reader = (events.body as ReadableStream<Uint8Array>).getReader();
		const initial = await readUntil(reader, `"id":"${id}"`);
		expect(initial).toContain('"messages":[]');
		expect(initial).toContain('"summary":true');
		conversation.state.name = "delta-name";
		conversation.changed();
		const delta = await readUntil(reader, '"name":"delta-name"');
		expect(delta).toContain("event: delta");
		expect(delta).not.toContain('"agent":');
		await reader.cancel();
		const reconnected = await get(port, "/api/conversations/events");
		const again = (reconnected.body as ReadableStream<Uint8Array>).getReader();
		const snapshot = await readUntil(again, '"name":"delta-name"');
		expect(snapshot).toContain('"messages":[]');
		expect(snapshot).not.toContain("event: delta");
		await again.cancel();
	});

	it("streams the agent's turn", async () => {
		const { id } = await opened();
		const events = await get(port, "/api/conversations/events");
		const reader = (events.body as ReadableStream<Uint8Array>).getReader();

		await prompt(port, id);
		const heardBack = await readUntil(reader, "Hello there.");
		await reader.cancel();

		expect(heardBack).toContain('"role":"agent"');
	});

	it("plays the file sent with a prompt from the server, a part at a time", async () => {
		const { id } = await opened();
		await prompt(port, id);
		const sent = (await conversations.find(id)).state.messages[0]?.parts[0];

		const played = await fetch(
			`http://127.0.0.1:${port}/api/conversations/${id}/attachments/${(sent as { name: string }).name}`,
			{ headers: { range: "bytes=0-2" } },
		);

		expect(sent).toMatchObject({ type: "file", title: "bug.mp4" });
		expect(played.status).toBe(206);
		expect(played.headers.get("content-type")).toBe("video/mp4");
		expect(await played.text()).toBe("mp4");
	}, 15_000);

	it.each([
		"Approve & start",
		"Approve",
		"Approve & review",
		"Not yet",
		"Request changes",
	] as const)(
		"refuses %s on a plan that is no longer the latest",
		async (action) => {
			const { id, conversation } = await opened();
			conversation.set({
				messages: [
					{
						role: "agent",
						plan: null,
						at: "2026-11-26T03:00:00Z",
						until: null,
						parts: [
							{
								type: "text",
								text: "## 📝 Plan: Retry uploads\n\nRetry once.",
							},
						],
					},
				],
			});
			const submit = (text: string) => {
				const url = new URL(
					`http://127.0.0.1:${port}/api/conversations/${id}/prompt`,
				);
				const body = new FormData();
				body.set("text", text);
				return fetch(url, {
					method: "POST",
					headers: { origin: url.origin },
					body,
				});
			};
			expect((await submit(`${action}: Older plan`)).status).toBe(400);
			const result = await submit(
				`${action}: Retry uploads\r\nPlan from 2026-11-26T03:00:00Z`,
			);
			expect(result.ok, await result.text()).toBe(true);
		},
	);

	it("refuses approving an earlier unapproved plan after follow-up turns", async () => {
		const { id, conversation } = await opened();
		conversation.set({
			messages: [
				{
					role: "agent",
					plan: null,
					at: "2026-11-26T03:00:00Z",
					until: null,
					parts: [
						{
							type: "text",
							text: "## 📝 Plan: Retry uploads\n\nRetry once.",
						},
					],
				},
				{
					role: "user",
					plan: null,
					at: "2026-11-26T03:01:00Z",
					until: null,
					parts: [
						{
							type: "text",
							text: "Not yet: Retry uploads\nPlan from 2026-11-26T03:00:00Z\n\nWhat about 413?",
						},
					],
				},
				{
					role: "agent",
					plan: null,
					at: "2026-11-26T03:02:00Z",
					until: null,
					parts: [{ type: "text", text: "413 stops retrying immediately." }],
				},
			],
		});
		const url = new URL(
			`http://127.0.0.1:${port}/api/conversations/${id}/prompt`,
		);
		const body = new FormData();
		body.set("text", "Approve: Retry uploads\nPlan from 2026-11-26T03:00:00Z");
		const result = await fetch(url, {
			method: "POST",
			headers: { origin: url.origin },
			body,
		});
		expect(result.status).toBe(400);
	});

	it("pins one, and stops it when archived", async () => {
		const { id } = await opened();

		const pinned = await json(port, `/api/conversations/${id}/pinned`, "PUT", {
			pinned: true,
		});
		const archived = await json(
			port,
			`/api/conversations/${id}/archived`,
			"PUT",
			{ archived: true },
		);

		expect(await pinned.json()).toMatchObject({ id, pinned: true });
		expect(await archived.json()).toMatchObject({
			id,
			status: "stopped",
			archived: true,
		});
		expect(agent.killed).toBe(1);
	});

	it.each([false, true])(
		"lists a summary with archived=%s, and serves it whole",
		async (archived) => {
			agent.turn = async (client, sessionId) => {
				await client.sessionUpdate({
					sessionId,
					update: {
						sessionUpdate: "tool_call",
						toolCallId: "t1",
						title: "Run ls",
						kind: "execute",
						status: "completed",
					},
				});
				await client.sessionUpdate({ sessionId, update: say("Done.") });
				return "end_turn";
			};
			const { id, conversation } = await opened();
			await conversation.prompt("go");
			// The turn ends when the agent says so, not when its last words have
			// been taken in: archive once the reply is in the conversation.
			await eventually(
				async () => types(conversation.state).length === 3,
				5_000,
			);
			await json(port, `/api/conversations/${id}/archived`, "PUT", {
				archived,
			});
			const { conversations: listed } = (await (
				await get(port, `/api/conversations`)
			).json()) as { conversations: ConversationState[] };
			const whole = (await (
				await get(port, `/api/conversations/${id}`)
			).json()) as ConversationState;

			expect(listed[0]?.summary).toBe(true);
			expect(types(listed[0] as ConversationState)).toEqual(["text", "text"]);
			expect(whole.summary).toBeUndefined();
			expect(types(whole)).toEqual(["text", "tool", "text"]);
		},
	);

	it("serves a page with its diagram request", async () => {
		const { id, conversation } = await opened();
		await conversation.artifacts.add({
			name: "page.html",
			mimeType: "text/html",
			bytes: new TextEncoder().encode("<body><p>page</p></body>"),
		});
		const base = `/api/conversations/${id}/artifacts/page.html/1`;
		const plain = await (await get(port, base)).text();

		expect(plain).toBe(`<body><p>page</p>${DIAGRAM_REQUEST}</body>`);
	});

	it("serves a version of an artifact, 404 gone once its bytes are deleted and 404 not_found for an unknown one", async () => {
		const { id, conversation } = await opened();
		const encoder = new TextEncoder();
		await conversation.artifacts.add({
			name: "page.html",
			mimeType: "text/html",
			bytes: encoder.encode("<p>one</p>"),
		});
		await conversation.artifacts.add({
			name: "page.html",
			mimeType: "text/html",
			bytes: encoder.encode("<p>two</p>"),
		});
		const at = (name: string, version: number) =>
			get(port, `/api/conversations/${id}/artifacts/${name}/${version}`);

		const page = await at("page.html", 2);
		const policy = page.headers.get("content-security-policy") ?? "";
		const pageText = await page.text();
		await conversation.artifacts.delete("page.html", 1, "deleted");
		const gone = await at("page.html", 1);
		const kept = await at("page.html", 2);
		const unknown = [await at("page.html", 3), await at("other.png", 1)];

		expect(page.status).toBe(200);
		expect(pageText).toBe(`<p>two</p>${DIAGRAM_REQUEST}`);
		expect(page.headers.get("content-type")).toBe("text/html");
		expect(policy).toContain("sandbox allow-scripts;");
		expect(policy).not.toContain("allow-same-origin");
		expect(policy).toContain("frame-ancestors 'self'");
		expect(gone.status).toBe(404);
		expect(await gone.json()).toMatchObject({ reason: "gone" });
		expect(kept.status).toBe(200);
		expect(unknown.map((each) => each.status)).toEqual([404, 404]);
		expect(await Promise.all(unknown.map((each) => each.json()))).toEqual([
			expect.objectContaining({ reason: "not_found" }),
			expect.objectContaining({ reason: "not_found" }),
		]);
	}, 15_000);

	it("deletes one version's bytes on a DELETE of that version, keeping the artifact listed", async () => {
		const { id, conversation } = await opened();
		const add = (text: string) =>
			conversation.artifacts.add({
				name: "page.html",
				mimeType: "text/html",
				bytes: new TextEncoder().encode(text),
			});
		await add("one");
		await add("two");
		const at = (version: string) =>
			`http://127.0.0.1:${port}/api/conversations/${id}/artifacts/page.html/${version}`;
		const del = (version: string) =>
			fetch(at(version), {
				method: "DELETE",
				headers: { origin: `http://127.0.0.1:${port}` },
			});

		const deleted = await del("1");
		const goneAfter = await fetch(at("1"));
		const keptAfter = await fetch(at("2"));
		const unknown = await del("9");
		const malformed = await del("x");

		expect(deleted.status).toBe(200);
		expect(goneAfter.status).toBe(404);
		expect(keptAfter.status).toBe(200);
		expect(conversation.state.artifacts[0]?.removedAt).toBeNull();
		expect(conversation.state.artifacts[0]?.versions[0]?.gone).toMatchObject({
			why: "deleted",
		});
		expect(unknown.status).toBe(404);
		expect(malformed.ok).toBe(false);
	}, 15_000);

	it("refuses a conversation in a task with no worktree", async () => {
		const response = await json(server.port, "/api/conversations", "POST", {
			agent: "fake",
			task: "nope",
		});

		expect(response.status).toBe(404);
		expect(agent.launched).toEqual([]);
	});

	it("removes a task, stopping each conversation in its tree and moving it to the main tree", async () => {
		await withAlpha();
		const id = await start(port, "alpha");
		const conversation = await conversations.find(id);
		await eventually(
			async () => conversation.state.status !== "starting",
			2_000,
		);
		const removeAs = (host: string) =>
			fetch(`http://127.0.0.1:${port}/api/tasks/alpha`, {
				method: "DELETE",
				headers: { host, origin: `http://${host}` },
			});

		// It discards work, so it answers only to this machine.
		const refused = await removeAs("repo.splates.example");
		const refusedGone = (await deps.service.find("alpha")).gone;
		const removed = await removeAs(`localhost:${port}`);

		expect(refused.status).toBe(403);
		expect(refusedGone).toBe(false);
		expect(removed.status).toBe(200);
		expect((await deps.service.find("alpha")).gone).toBe(true);
		expect(conversation.state).toMatchObject({
			task: null,
			lastTask: "alpha",
			status: "stopped",
			archived: false,
		});
		expect(agent.killed).toBe(1);
		expect(await (await removeAs(`localhost:${port}`)).json()).toMatchObject({
			reason: "already_removed",
		});
	});

	it("follows its agent into a task, but not into a part of its own task", async () => {
		await withAlpha();
		await add(deps, "part", { base: "task/alpha" });
		await add(deps, "subpart", { base: "task/part" });
		await add(deps, "beta");
		const id = await start(port, "alpha");
		const moveTo = async (task: string, base?: string) =>
			(
				(await (
					await json(port, `/api/conversations/${id}/task`, "PUT", {
						task,
						base,
					})
				).json()) as ConversationState
			).task;

		// A subagent claiming a part runs with this conversation's env.
		const part = await moveTo("part");
		const subpart = await moveTo("subpart");
		// Handing a part out tells the server before its record names the
		// base, so the add sends the base itself.
		const added: (string | null)[] = [];
		await add(deps, "late", {
			base: "task/alpha",
			onTree: async () => {
				added.push(await moveTo("late", "task/alpha"));
			},
		});
		const beta = await moveTo("beta");

		expect([part, subpart, added, beta]).toEqual([
			"alpha",
			"alpha",
			["alpha"],
			"beta",
		]);
	});

	it("answers only to this machine, even for a host the board lets in", async () => {
		const as = (host: string, path: string) =>
			fetch(`http://127.0.0.1:${server.port}${path}`, {
				headers: { host },
			});

		const snapshot = await as("repo.splates.example", "/api/snapshot");
		const refused = await as("repo.splates.example", "/api/conversations");
		const local = await as(`localhost:${server.port}`, "/api/conversations");

		expect(snapshot.status).toBe(200);
		expect(refused.status).toBe(403);
		expect(await refused.json()).toMatchObject({
			message:
				"conversations and terminals run commands on this machine: open the page on it, or put Cloudflare Access in front with --access-team and --access-aud",
		});
		expect(local.status).toBe(200);
	});

	it("treats a task with an active premerge (mergeSince) as merging during pause", async () => {
		await withAlpha();
		const alpha = await deps.service.find("alpha");
		await alpha.take({
			status: "working",
			mergeSince: new Date().toISOString(),
			gate: "running",
		});
		const release = Promise.withResolvers<void>();
		agent.turn = async (_client, _sessionId, text) => {
			said.push(text);
			if (said.length === 1) {
				await release.promise;
			}
			return "end_turn";
		};
		const id = await start(port, "alpha");
		const conversation = await conversations.find(id);
		await eventually(async () => conversation.state.status === "idle", 2_000);
		void conversation.prompt("merge it");
		await eventually(
			async () => conversation.state.status === "running",
			2_000,
		);

		const paused = await json(
			port,
			`/api/conversations/${id}/pause`,
			"POST",
			{},
		);
		expect(paused.status).toBe(200);
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(agent.cancelled).toBe(0);

		release.resolve();
		await eventually(async () => said.length >= 2, 2_000);
		expect(said[1]).toContain("[SPLATES CHECKPOINT]");
	});

	it("archives after a merge finishes when prompted with archiveAfterMerge", async () => {
		await withAlpha();
		const release = Promise.withResolvers<void>();
		let turn = 0;
		agent.turn = async (client, sessionId) => {
			turn += 1;
			if (turn === 1) {
				await client.sessionUpdate({
					sessionId,
					update: say(
						"## 📝 Plan: alpha\n\n**Goal:** Ship it.\n\n**Details:**\n- **Build it:** now.\n\n**Tags:**\n- Small: one change.",
					),
				});
				return "end_turn";
			}
			await release.promise;
			await client.sessionUpdate({
				sessionId,
				update: say("## ✅ Merged alpha onto main\n\nMerged alpha."),
			});
			return "end_turn";
		};
		const id = await start(port, "alpha");
		const conversation = await conversations.find(id);
		await eventually(async () => conversation.state.status === "idle", 2_000);
		await conversation.prompt("plan it", [], undefined, { person: true });
		await eventually(async () => conversation.state.status === "idle", 2_000);

		const form = new FormData();
		form.set("text", "Approve: alpha");
		form.set("archiveAfterMerge", "true");
		const prompted = fetch(
			`http://127.0.0.1:${port}/api/conversations/${id}/prompt`,
			{
				method: "POST",
				headers: { origin: `http://127.0.0.1:${port}` },
				body: form,
			},
		);
		await eventually(
			async () => conversation.state.status === "running",
			2_000,
		);
		expect(conversation.state.archiveAfterMerge).toBe(true);

		const moved = await json(port, `/api/conversations/${id}/task`, "PUT", {
			task: null,
			from: "alpha",
			ended: "merged",
		});
		expect(moved.status).toBe(200);
		release.resolve();
		expect((await prompted).status).toBe(200);
		await eventually(async () => conversation.state.archived, 2_000);
		expect(conversation.state.archiveAfterMerge).toBeUndefined();
	});

	it("returns to an earlier still-open task without archiving when a side task merges", async () => {
		await withAlpha();
		await add(deps, "beta");
		const release = Promise.withResolvers<void>();
		let turn = 0;
		agent.turn = async (client, sessionId) => {
			turn += 1;
			if (turn === 1) {
				await client.sessionUpdate({
					sessionId,
					update: say(
						"## 📝 Plan: beta\n\n**Goal:** Side fix.\n\n**Details:**\n- **Fix:** now.\n\n**Tags:**\n- Small: one change.",
					),
				});
				return "end_turn";
			}
			await release.promise;
			await client.sessionUpdate({
				sessionId,
				update: say("## ✅ Merged beta onto main\n\nMerged beta."),
			});
			return "end_turn";
		};
		const id = await start(port, "alpha");
		const conversation = await conversations.find(id);
		await eventually(async () => conversation.state.status === "idle", 2_000);

		const toBeta = await json(port, `/api/conversations/${id}/task`, "PUT", {
			task: "beta",
			base: "main",
		});
		expect(toBeta.status).toBe(200);
		expect(conversation.state.task).toBe("beta");

		await conversation.prompt("plan beta", [], undefined, { person: true });
		await eventually(async () => conversation.state.status === "idle", 2_000);

		const form = new FormData();
		form.set("text", "Approve: beta");
		form.set("archiveAfterMerge", "true");
		const prompted = fetch(
			`http://127.0.0.1:${port}/api/conversations/${id}/prompt`,
			{
				method: "POST",
				headers: { origin: `http://127.0.0.1:${port}` },
				body: form,
			},
		);
		await eventually(
			async () => conversation.state.status === "running",
			2_000,
		);
		expect(conversation.state.archiveAfterMerge).toBe(true);

		const mergedBeta = await json(
			port,
			`/api/conversations/${id}/task`,
			"PUT",
			{
				task: null,
				from: "beta",
				ended: "merged",
			},
		);
		expect(mergedBeta.status).toBe(200);
		expect(conversation.state.task).toBe("alpha");
		expect(conversation.state.archiveAfterMerge).toBeUndefined();
		release.resolve();
		expect((await prompted).status).toBe(200);
		await eventually(
			async () => conversation.state.status === "stopped",
			2_000,
		);
		expect(conversation.state.archived).toBe(false);
		expect(conversation.state.task).toBe("alpha");
	});

	it("disarms archiveAfterMerge through PUT /api/conversations/:id/archive-after-merge", async () => {
		await withAlpha();
		const release = Promise.withResolvers<void>();
		let turn = 0;
		agent.turn = async (client, sessionId) => {
			turn += 1;
			if (turn === 1) {
				await client.sessionUpdate({
					sessionId,
					update: say(
						"## 📝 Plan: alpha\n\n**Goal:** Ship it.\n\n**Details:**\n- **Build it:** now.\n\n**Tags:**\n- Small: one change.",
					),
				});
				return "end_turn";
			}
			await release.promise;
			await client.sessionUpdate({
				sessionId,
				update: say("## ✅ Merged alpha onto main\n\nMerged alpha."),
			});
			return "end_turn";
		};
		const id = await start(port, "alpha");
		const conversation = await conversations.find(id);
		await eventually(async () => conversation.state.status === "idle", 2_000);
		await conversation.prompt("plan it", [], undefined, { person: true });
		await eventually(async () => conversation.state.status === "idle", 2_000);

		const form = new FormData();
		form.set("text", "Approve: alpha");
		form.set("archiveAfterMerge", "true");
		const prompted = fetch(
			`http://127.0.0.1:${port}/api/conversations/${id}/prompt`,
			{
				method: "POST",
				headers: { origin: `http://127.0.0.1:${port}` },
				body: form,
			},
		);
		await eventually(
			async () => conversation.state.status === "running",
			2_000,
		);
		expect(conversation.state.archiveAfterMerge).toBe(true);

		const disarmed = await json(
			port,
			`/api/conversations/${id}/archive-after-merge`,
			"PUT",
			{ armed: false },
		);
		expect(disarmed.status).toBe(200);
		expect(conversation.state.archiveAfterMerge).toBeUndefined();

		const moved = await json(port, `/api/conversations/${id}/task`, "PUT", {
			task: null,
			from: "alpha",
			ended: "merged",
		});
		expect(moved.status).toBe(200);
		release.resolve();
		expect((await prompted).status).toBe(200);
		await eventually(
			async () => conversation.state.status === "stopped",
			2_000,
		);
		expect(conversation.state.archived).toBe(false);
	});

	it("auto-archives when PUT /api/conversations/:id/task reports a blocked removal", async () => {
		await withAlpha();
		const release = Promise.withResolvers<void>();
		agent.turn = async (client, sessionId) => {
			await release.promise;
			await client.sessionUpdate({
				sessionId,
				update: say("## ⏸ Blocked alpha: waiting on #12\n\nNeeds #12."),
			});
			return "end_turn";
		};
		const id = await start(port, "alpha");
		const conversation = await conversations.find(id);
		await eventually(async () => conversation.state.status === "idle", 2_000);

		const prompted = conversation.prompt("work on alpha", [], undefined, {
			person: true,
		});
		await eventually(
			async () => conversation.state.status === "running",
			2_000,
		);

		const moved = await json(port, `/api/conversations/${id}/task`, "PUT", {
			task: null,
			from: "alpha",
			ended: "removed",
			reason: "blocked",
		});
		expect(moved.status).toBe(200);
		release.resolve();
		await prompted;
		await eventually(async () => conversation.state.archived, 2_000);
		expect(conversation.state.archived).toBe(true);
	});

	it("refuses a start from another site", async () => {
		const response = await fetch(
			`http://127.0.0.1:${server.port}/api/conversations`,
			{
				method: "POST",
				headers: { origin: "https://evil.example" },
				body: JSON.stringify({ agent: "fake" }),
			},
		);

		expect(response.status).toBe(403);
		expect(agent.launched).toEqual([]);
	});

	it("accepts chunked staged video uploads for conversations and todos, stores them on local disk outside SQLite, and serves Range requests", async () => {
		const id = await start(server.port, null);
		const origin = `http://127.0.0.1:${server.port}`;

		const startRes = await fetch(`${origin}/api/uploads`, {
			method: "POST",
			headers: { origin, "content-type": "application/json" },
			body: JSON.stringify({
				name: "repro.mp4",
				mimeType: "video/mp4",
				size: 10,
			}),
		});
		expect(startRes.status).toBe(200);
		const staged = (await startRes.json()) as { id: string; chunkSize: number };
		expect(staged.chunkSize).toBeGreaterThan(0);

		const part1 = await fetch(`${origin}/api/uploads/${staged.id}`, {
			method: "PUT",
			headers: { origin, "x-upload-offset": "0" },
			body: new TextEncoder().encode("01234"),
		});
		expect(part1.status).toBe(200);

		const part2 = await fetch(`${origin}/api/uploads/${staged.id}`, {
			method: "PUT",
			headers: { origin, "x-upload-offset": "5" },
			body: new TextEncoder().encode("56789"),
		});
		expect(part2.status).toBe(200);

		const done = await fetch(`${origin}/api/uploads/${staged.id}/complete`, {
			method: "POST",
			headers: { origin },
		});
		expect(done.status).toBe(200);

		const form = new FormData();
		form.set("text", "watch this clip");
		form.append("upload", staged.id);
		const prompted = await fetch(`${origin}/api/conversations/${id}/prompt`, {
			method: "POST",
			headers: { origin },
			body: form,
		});
		expect(prompted.status).toBe(200);
		const state = (await prompted.json()) as ConversationState;
		const sent = state.messages
			.flatMap((message) => message.parts)
			.find((part) => part.type === "file");
		expect(sent).toMatchObject({
			type: "file",
			title: "repro.mp4",
			mimeType: "video/mp4",
		});
		const fileName = (sent as { name: string }).name;

		// 3. Stored on local disk under media/, NOT inside SQLite conversation kv!
		expect(
			await deps.storage.collection(`conversations/${id}`).readBytes(fileName),
		).toBeNull();
		expect(
			await deps.fs.exists(
				`${deps.dir}/media/files/conversations/${id}/${fileName}`,
			),
		).toBe(true);

		const partial = await fetch(
			`${origin}/api/conversations/${id}/attachments/${fileName}`,
			{ headers: { range: "bytes=2-5" } },
		);
		expect(partial.status).toBe(206);
		expect(partial.headers.get("content-type")).toBe("video/mp4");
		expect(partial.headers.get("content-range")).toBe("bytes 2-5/10");
		expect(await partial.text()).toBe("2345");

		const todoStart = await fetch(`${origin}/api/uploads`, {
			method: "POST",
			headers: { origin, "content-type": "application/json" },
			body: JSON.stringify({
				name: "todo-clip.m4v",
				mimeType: "video/mp4",
				size: 6,
			}),
		});
		const todoStaged = (await todoStart.json()) as { id: string };
		await fetch(`${origin}/api/uploads/${todoStaged.id}`, {
			method: "PUT",
			headers: { origin, "x-upload-offset": "0" },
			body: new TextEncoder().encode("abcdef"),
		});
		await fetch(`${origin}/api/uploads/${todoStaged.id}/complete`, {
			method: "POST",
			headers: { origin },
		});
		const todoForm = new FormData();
		todoForm.set("subject", "Fix video stutter");
		todoForm.append("upload", todoStaged.id);
		const todoRes = await fetch(`${origin}/api/todos`, {
			method: "POST",
			headers: { origin },
			body: todoForm,
		});
		expect(todoRes.status).toBe(200);
		const todo = (await todoRes.json()) as { files: string[] };
		expect(todo.files).toHaveLength(1);
		expect(todo.files[0]).toContain("/media/files/");

		const todoRange = await fetch(
			`${origin}/api/file?${new URLSearchParams({ path: todo.files[0] as string })}`,
			{ headers: { range: "bytes=1-3" } },
		);
		expect(todoRange.status).toBe(206);
		expect(todoRange.headers.get("content-type")).toBe("video/mp4");
		expect(await todoRange.text()).toBe("bcd");
	});
});

const held = {
	sessionId: "cli-1",
	title: "From the CLI",
	replay: [heard("hello"), say("Hi.")],
};

/** A prompt with a file, sent again until the agent has opened its session. */
async function prompt(port: number, id: string): Promise<void> {
	const form = new FormData();
	form.set("text", "hi");
	form.append(
		"file",
		new File(["mp4 bytes"], "bug.mp4", { type: "video/mp4" }),
	);
	await eventually(
		async () =>
			(
				await fetch(`http://127.0.0.1:${port}/api/conversations/${id}/prompt`, {
					method: "POST",
					headers: { origin: `http://127.0.0.1:${port}` },
					body: form,
				})
			).status === 200,
		2_000,
	);
}

async function start(port: number, task: string | null): Promise<string> {
	const started = await json(port, "/api/conversations", "POST", {
		agent: "fake",
		task,
	});
	return ((await started.json()) as { id: string }).id;
}

function types(state: ConversationState): string[] {
	return state.messages.flatMap((message) =>
		message.parts.map((part) => part.type),
	);
}
