import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { CounterIdProvider } from "core/id";
import { FakeFs, FakePs } from "core/system/testing";
import { FakeTimer, FakeWallClock } from "core/time/testing";
import { FakeAgent, say } from "../agents/testing";
import { RECONNECT } from "../plans";
import { LocalWorkerMachine } from "../workers";
import { type Conversation, Conversations } from "./index";
import { once, until } from "./testing";

const AGENT = { id: "fake", name: "Fake", argv: ["fake-acp"] };

class RecordingMachine extends LocalWorkerMachine {
	readonly stopped: { path: string; exclude: readonly number[] }[] = [];

	override async stopUnder(
		path: string,
		exclude: readonly number[] = [],
	): Promise<void> {
		this.stopped.push({ path, exclude });
	}
}

describe("Conversation move", () => {
	let fs: FakeFs;
	let timer: FakeTimer;
	let clock: FakeWallClock;
	let agent: FakeAgent;
	let conversations: Conversations;

	beforeEach(async () => {
		fs = new FakeFs();
		// The trees the agents run in, which a resume looks for.
		for (const tree of [
			"/repo",
			"/repo-splates/login",
			"/repo-splates/signup",
		]) {
			await fs.mkdir(tree);
		}
		timer = new FakeTimer();
		clock = new FakeWallClock(Date.parse("2026-10-11T10:00:00Z"));
		agent = new FakeAgent();
		conversations = new Conversations(
			"/repo/.git/splates/conversations",
			[AGENT],
			{
				fs,
				timer,
				clock,
				ids: new CounterIdProvider(),
				launch: agent.launch,
			},
		);
	});

	afterEach(() => conversations.disposeAsync());

	const started = async () => {
		const conversation = await conversations.start("fake", {
			task: "login",
			cwd: "/repo-splates/login",
		});
		await until(conversation, "idle");
		return conversation;
	};

	it("moves into a task's tree and back, and resumes where it was moved to", async () => {
		agent.turn = async () => "end_turn";
		const conversation = await started();

		conversation.move("signup", "/repo-splates/signup", "task/auth", "c0");

		expect(conversation.state.task).toBe("signup");
		expect(conversation.state.lastTask).toBe("signup");
		expect(conversation.state.lastBase).toBe("task/auth");
		expect(conversation.state.lastCaller).toBe("c0");
		await conversation.stop();
		await conversation.prompt("go on");
		await until(conversation, "idle");
		expect(agent.launched.at(-1)?.cwd).toBe("/repo-splates/signup");

		conversation.move(null, "/repo");
		expect(conversation.state.lastTask).toBe("signup");
		expect(conversation.state.lastBase).toBe("task/auth");
		await conversation.stop();
		const reread = new Conversations(
			"/repo/.git/splates/conversations",
			[AGENT],
			{ fs, timer, clock, launch: agent.launch },
		);
		const [read] = await reread.list();
		expect(read?.state.task).toBeNull();
		expect(read?.state.lastTask).toBe("signup");
		expect(read?.state.lastBase).toBe("task/auth");
		expect(read?.state.lastCaller).toBe("c0");
		await read?.prompt("and on");
		await until(read as Conversation, "idle");
		expect(agent.launched.at(-1)?.cwd).toBe("/repo");
		await reread.disposeAsync();
	});

	it("stops at the end of the turn that left its worktree, and resumes in the main tree", async () => {
		const release = Promise.withResolvers<void>();
		agent.turn = async () => {
			await release.promise;
			return "end_turn";
		};
		const conversation = await conversations.start("fake", {
			task: "login",
			cwd: "/repo-splates/login",
		});
		await conversation.prompt("merge it");
		await until(conversation, "running");

		conversation.move(null, "/repo");
		release.resolve();
		await until(conversation, "stopped");

		agent.turn = async () => "end_turn";
		await conversation.prompt("go on");
		await until(conversation, "idle");
		expect(agent.launched.at(-1)?.cwd).toBe("/repo");
	});

	it("resumes in the main tree once its task's worktree is gone", async () => {
		agent.turn = async () => "end_turn";
		const conversation = await started();
		await conversation.stop();
		await fs.rm("/repo-splates/login", { recursive: true });
		const reread = new Conversations(
			"/repo/.git/splates/conversations",
			[AGENT],
			{ fs, timer, clock, launch: agent.launch, root: "/repo" },
		);
		const [read] = await reread.list();

		await read?.prompt("go on");
		await until(read as Conversation, "idle");

		expect(agent.launched.at(-1)?.cwd).toBe("/repo");
		expect(read?.state.task).toBeNull();
		expect(read?.state.lastTask).toBe("login");
		await reread.disposeAsync();
	});

	it("stops immediately when moved off its worktree while idle with nothing awaited", async () => {
		agent.turn = async () => "end_turn";
		const conversation = await started();

		conversation.move(null, "/repo");
		await until(conversation, "stopped");

		await conversation.prompt("go on");
		await until(conversation, "idle");
		expect(agent.launched.at(-1)?.cwd).toBe("/repo");
	});

	it("waits until an awaited background command's wakeup turn ends before stopping off a deleted worktree", async () => {
		const release = Promise.withResolvers<void>();
		agent.turn = async () => {
			await release.promise;
			return "end_turn";
		};
		const conversation = await started();
		conversation.set({
			wakes: true,
			background: [
				{
					id: "bg-merge",
					name: "splates merge",
					command: "splates merge",
					subagent: null,
					state: "running",
					output: null,
				},
			],
		});

		conversation.move(null, "/repo");
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(conversation.state.status).toBe("idle");
		expect(agent.killed).toBe(0);

		const wakeup = conversation.prompt("merged");
		await until(conversation, "running");
		release.resolve();
		await wakeup;
		await until(conversation, "stopped");

		agent.turn = async () => "end_turn";
		await conversation.prompt("next");
		await until(conversation, "idle");
		expect(agent.launched.at(-1)?.cwd).toBe("/repo");
	});

	it("says why it cannot resume once its tree is gone and no main tree is known", async () => {
		agent.turn = async () => "end_turn";
		const conversation = await started();
		await conversation.stop();
		await fs.rm("/repo-splates/login", { recursive: true });

		expect(conversation.prompt("go on")).rejects.toThrow(
			"/repo-splates/login is gone",
		);
		expect(agent.launched).toHaveLength(1);
	});

	it("sweeps leftover processes after a short wait when leaving a worktree mid-turn, excluding the agent pid, then sweeps again once the turn ends", async () => {
		const machine = new RecordingMachine(new FakePs(), fs);
		const tracked = new Conversations(
			"/repo/.git/splates/conversations",
			[AGENT],
			{
				fs,
				timer,
				clock,
				ids: new CounterIdProvider(),
				launch: agent.launch,
				machine,
			},
		);
		const release = Promise.withResolvers<void>();
		agent.pid = 7777;
		agent.turn = async () => {
			await release.promise;
			return "end_turn";
		};
		const conversation = await tracked.start("fake", {
			task: "login",
			cwd: "/repo-splates/login",
		});
		await conversation.prompt("merge it");
		await until(conversation, "running");

		conversation.move(null, "/repo");
		// Does not sweep immediately so the merge command can finish exiting.
		expect(machine.stopped).toEqual([]);

		timer.fireTimeouts();
		expect(machine.stopped).toEqual([
			{ path: "/repo-splates/login", exclude: [7777] },
		]);

		release.resolve();
		await until(conversation, "stopped");
		await Bun.sleep(0);
		expect(machine.stopped).toEqual([
			{ path: "/repo-splates/login", exclude: [7777] },
			{ path: "/repo-splates/login", exclude: [] },
		]);
		await tracked.disposeAsync();
	});

	it("cancels the delayed mid-turn sweep when the turn finishes first, sweeping once after stopping", async () => {
		const machine = new RecordingMachine(new FakePs(), fs);
		const tracked = new Conversations(
			"/repo/.git/splates/conversations",
			[AGENT],
			{
				fs,
				timer,
				clock,
				ids: new CounterIdProvider(),
				launch: agent.launch,
				machine,
			},
		);
		const release = Promise.withResolvers<void>();
		agent.pid = 7777;
		agent.turn = async () => {
			await release.promise;
			return "end_turn";
		};
		const conversation = await tracked.start("fake", {
			task: "login",
			cwd: "/repo-splates/login",
		});
		await conversation.prompt("merge it");
		await until(conversation, "running");

		conversation.move(null, "/repo");
		release.resolve();
		await until(conversation, "stopped");
		await Bun.sleep(0);
		timer.fireTimeouts();

		expect(machine.stopped).toEqual([
			{ path: "/repo-splates/login", exclude: [] },
		]);
		await tracked.disposeAsync();
	});

	it("sweeps leftover processes immediately when leaving a worktree while idle or already stopped", async () => {
		const machine = new RecordingMachine(new FakePs(), fs);
		const tracked = new Conversations(
			"/repo/.git/splates/conversations",
			[AGENT],
			{
				fs,
				timer,
				clock,
				ids: new CounterIdProvider(),
				launch: agent.launch,
				machine,
			},
		);
		agent.turn = async () => "end_turn";
		const idleConv = await tracked.start("fake", {
			task: "login",
			cwd: "/repo-splates/login",
		});
		await until(idleConv, "idle");

		idleConv.move(null, "/repo");
		await until(idleConv, "stopped");
		await Bun.sleep(0);
		expect(machine.stopped).toEqual([
			{ path: "/repo-splates/login", exclude: [] },
		]);

		const stoppedConv = await tracked.start("fake", {
			task: "signup",
			cwd: "/repo-splates/signup",
		});
		await until(stoppedConv, "idle");
		await stoppedConv.stop();

		stoppedConv.move(null, "/repo");
		await Bun.sleep(0);
		expect(machine.stopped).toEqual([
			{ path: "/repo-splates/login", exclude: [] },
			{ path: "/repo-splates/signup", exclude: [] },
		]);
		await tracked.disposeAsync();
	});

	it("archives once the merged task's turn ends cleanly when armed with archiveAfterMerge", async () => {
		const release = Promise.withResolvers<void>();
		let turn = 0;
		agent.turn = async (client, sessionId) => {
			turn += 1;
			if (turn === 1) {
				await client.sessionUpdate({
					sessionId,
					update: say(
						"## 📝 Plan: login\n\n**Goal:** Ship it.\n\n**Details:**\n- **Build it:** now.\n\n**Tags:**\n- Small: one change.",
					),
				});
				return "end_turn";
			}
			await release.promise;
			await client.sessionUpdate({
				sessionId,
				update: say("## ✅ Merged login onto main\n\nLogin now works."),
			});
			return "end_turn";
		};
		const conv = await started();
		await conv.prompt("plan it", [], undefined, { person: true });
		await until(conv, "idle");

		const running = conv.prompt("Approve: login", [], undefined, {
			person: true,
			archiveAfterMerge: true,
		});
		await until(conv, "running");
		expect(conv.state.archiveAfterMerge).toBe(true);

		conv.move(null, "/repo", null, null, { merged: true });
		expect(conv.state.archived).toBe(false);

		release.resolve();
		await running;
		await once(conv, () => conv.state.archived);
		expect(conv.state.archived).toBe(true);
		expect(conv.state.archiveAfterMerge).toBeUndefined();
	});

	it("keeps archiveAfterMerge armed across mid-build questions, follow-up turns, and cancel until merge", async () => {
		const release = Promise.withResolvers<void>();
		let turn = 0;
		agent.turn = async (client, sessionId) => {
			turn += 1;
			if (turn === 1) {
				await client.sessionUpdate({
					sessionId,
					update: say(
						"## 📝 Plan: pause\n\n**Goal:** Ship it.\n\n**Details:**\n- **Build it:** now.\n\n**Tags:**\n- Small: one change.",
					),
				});
				return "end_turn";
			}
			if (turn === 2) {
				await client.sessionUpdate({
					sessionId,
					update: say(
						"1. Keep the old flag?\n   - (a) Yes (chosen)\n   - (b) No",
					),
				});
				return "end_turn";
			}
			if (turn === 3) {
				await release.promise;
				return "cancelled";
			}
			await client.sessionUpdate({
				sessionId,
				update: say("## ✅ Merged pause onto main\n\nMerged."),
			});
			return "end_turn";
		};
		const conv = await started();
		await conv.prompt("plan it", [], undefined, { person: true });
		await until(conv, "idle");
		await conv.prompt("Approve: pause", [], undefined, {
			person: true,
			archiveAfterMerge: true,
		});
		await until(conv, "idle");
		expect(conv.state.archived).toBe(false);
		expect(conv.state.archiveAfterMerge).toBe(true);

		// Answering in between and cancelling a turn both keep archiveAfterMerge armed.
		await conv.prompt("Yes, keep it", [], undefined, { person: true });
		await until(conv, "running");
		const stop = conv.cancel();
		release.resolve();
		await stop;
		expect(conv.state.archived).toBe(false);
		expect(conv.state.archiveAfterMerge).toBe(true);

		const mergedTurn = conv.prompt("go ahead and merge", [], undefined, {
			person: true,
		});
		conv.move(null, "/repo", null, null, { merged: true });
		await mergedTurn;
		await once(conv, () => conv.state.archived);
		expect(conv.state.archived).toBe(true);
		expect(conv.state.archiveAfterMerge).toBeUndefined();
	});

	it("disarms archiveAfterMerge explicitly via setArchiveAfterMerge(false), even after merge lands mid-turn", async () => {
		const release = Promise.withResolvers<void>();
		let turn = 0;
		agent.turn = async (client, sessionId) => {
			turn += 1;
			if (turn === 1) {
				await client.sessionUpdate({
					sessionId,
					update: say(
						"## 📝 Plan: disarm\n\n**Goal:** Ship it.\n\n**Details:**\n- **Build it:** now.\n\n**Tags:**\n- Small: one change.",
					),
				});
				return "end_turn";
			}
			await release.promise;
			await client.sessionUpdate({
				sessionId,
				update: say("## ✅ Merged disarm onto main\n\nMerged."),
			});
			return "end_turn";
		};
		const conv = await started();
		await conv.prompt("plan it", [], undefined, { person: true });
		await until(conv, "idle");
		const running = conv.prompt("Approve: disarm", [], undefined, {
			person: true,
			archiveAfterMerge: true,
		});
		await until(conv, "running");
		conv.move(null, "/repo", null, null, { merged: true });
		conv.setArchiveAfterMerge(false);
		expect(conv.state.archiveAfterMerge).toBeUndefined();
		release.resolve();
		await running;
		await until(conv, "stopped");
		expect(conv.state.archived).toBe(false);
	});

	it("clears archiveAfterMerge without archiving on task removal", async () => {
		const release = Promise.withResolvers<void>();
		let turn = 0;
		agent.turn = async (client, sessionId) => {
			turn += 1;
			if (turn === 1) {
				await client.sessionUpdate({
					sessionId,
					update: say(
						"## 📝 Plan: drop\n\n**Goal:** Ship it.\n\n**Details:**\n- **Build it:** now.\n\n**Tags:**\n- Small: one change.",
					),
				});
				return "end_turn";
			}
			await release.promise;
			return "end_turn";
		};
		const removed = await started();
		await removed.prompt("plan it", [], undefined, { person: true });
		await until(removed, "idle");
		await removed.prompt("Approve: drop", [], undefined, {
			person: true,
			archiveAfterMerge: true,
		});
		await until(removed, "running");
		removed.move(null, "/repo", null, null, { merged: false });
		expect(removed.state.archiveAfterMerge).toBeUndefined();
		release.resolve();
		await until(removed, "stopped");
		expect(removed.state.archived).toBe(false);
	});

	it("clears archiveAfterMerge without archiving when the merged reply leaves a card waiting", async () => {
		const release = Promise.withResolvers<void>();
		let turn = 0;
		agent.turn = async (client, sessionId) => {
			turn += 1;
			if (turn === 1) {
				await client.sessionUpdate({
					sessionId,
					update: say(
						"## 📝 Plan: waiting\n\n**Goal:** Ship it.\n\n**Details:**\n- **Build it:** now.\n\n**Tags:**\n- Small: one change.",
					),
				});
				return "end_turn";
			}
			await release.promise;
			await client.sessionUpdate({
				sessionId,
				update: say(
					"## ✅ Merged login onto main\n\nMerged.\n\n1. Queue the follow-up?\n   - (a) Yes (chosen)\n   - (b) No",
				),
			});
			return "end_turn";
		};
		const waiting = await started();
		await waiting.prompt("plan it", [], undefined, { person: true });
		await until(waiting, "idle");
		await waiting.prompt("Approve: waiting", [], undefined, {
			person: true,
			archiveAfterMerge: true,
		});
		await until(waiting, "running");
		waiting.move(null, "/repo", null, null, { merged: true });
		release.resolve();
		await until(waiting, "stopped");
		expect(waiting.state.archived).toBe(false);
		expect(waiting.state.archiveAfterMerge).toBeUndefined();
	});

	it("reconnects cleanly in the main tree when the agent drops mid-turn after merging", async () => {
		const machine = new RecordingMachine(new FakePs(), fs);
		const tracked = new Conversations(
			"/repo/.git/splates/conversations",
			[AGENT],
			{
				fs,
				timer,
				clock,
				ids: new CounterIdProvider(),
				launch: agent.launch,
				machine,
			},
		);
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const seen: string[] = [];
		agent.turn = async (client, sessionId, text) => {
			seen.push(text);
			if (text === RECONNECT) {
				await client.sessionUpdate({
					sessionId,
					update: say("## ✅ Merged login onto main\n\nLogin now works."),
				});
				return "end_turn";
			}
			entered.resolve();
			await release.promise;
			return "end_turn";
		};
		const conv = await tracked.start("fake", {
			task: "login",
			cwd: "/repo-splates/login",
		});
		await conv.prompt("merge it");
		await entered.promise;

		conv.move(null, "/repo", null, null, { merged: true });
		agent.crash();
		agent.disconnect();
		await until(conv, "failed");
		await Bun.sleep(0);

		expect(machine.stopped).toEqual([
			{ path: "/repo-splates/login", exclude: [] },
		]);

		timer.fireTimeouts();
		await once(
			conv,
			() => seen.includes(RECONNECT) && conv.state.status === "idle",
		);

		expect(seen).toEqual(["merge it", RECONNECT]);
		expect(agent.launched.at(-1)?.cwd).toBe("/repo");
		expect(conv.state.messages.at(-1)?.interrupted).toBeUndefined();
		expect(conv.state.messages.some((each) => each.queued)).toBe(false);
		expect(machine.stopped).toEqual([
			{ path: "/repo-splates/login", exclude: [] },
		]);
		await tracked.disposeAsync();
	});

	it("preserves archiveAfterMerge across a post-merge disconnect and archives once reconnect finishes cleanly", async () => {
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const seen: string[] = [];
		agent.turn = async (client, sessionId, text) => {
			seen.push(text);
			if (text === "plan it") {
				await client.sessionUpdate({
					sessionId,
					update: say(
						"## 📝 Plan: login\n\n**Goal:** Ship it.\n\n**Details:**\n- **Build it:** now.\n\n**Tags:**\n- Small: one change.",
					),
				});
				return "end_turn";
			}
			if (text === RECONNECT) {
				await client.sessionUpdate({
					sessionId,
					update: say("## ✅ Merged login onto main\n\nLogin now works."),
				});
				return "end_turn";
			}
			entered.resolve();
			await release.promise;
			return "end_turn";
		};
		const conv = await started();
		await conv.prompt("plan it", [], undefined, { person: true });
		await until(conv, "idle");

		await conv.prompt("Approve: login", [], undefined, {
			person: true,
			archiveAfterMerge: true,
		});
		await entered.promise;

		conv.move(null, "/repo", null, null, { merged: true });
		agent.crash();
		agent.disconnect();
		await until(conv, "failed");
		await Bun.sleep(0);

		// Must not archive the crashed conversation before reconnect runs.
		expect(conv.state.archived).toBe(false);
		expect(conv.state.archiveAfterMerge).toBe(true);

		timer.fireTimeouts();
		await once(conv, () => conv.state.archived);

		expect(seen).toEqual(["plan it", "Approve: login", RECONNECT]);
		expect(conv.state.archived).toBe(true);
		expect(conv.state.archiveAfterMerge).toBeUndefined();
		expect(conv.state.messages.at(-1)?.interrupted).toBeUndefined();
	});

	it("does not archive when a post-merge turn ends with an error instead of cleanly", async () => {
		const release = Promise.withResolvers<void>();
		let turns = 0;
		agent.turn = async (client, sessionId) => {
			turns += 1;
			if (turns === 1) {
				await client.sessionUpdate({
					sessionId,
					update: say(
						"## 📝 Plan: login\n\n**Goal:** Ship it.\n\n**Details:**\n- **Build it:** now.\n\n**Tags:**\n- Small: one change.",
					),
				});
				return "end_turn";
			}
			await release.promise;
			throw new Error("prompt failed");
		};
		const conv = await started();
		await conv.prompt("plan it", [], undefined, { person: true });
		await until(conv, "idle");

		await conv.prompt("Approve: login", [], undefined, {
			person: true,
			archiveAfterMerge: true,
		});
		await until(conv, "running");

		conv.move(null, "/repo", null, null, { merged: true });
		release.resolve();
		await until(conv, "stopped");

		expect(conv.state.archived).toBe(false);
		expect(conv.state.archiveAfterMerge).toBeUndefined();
	});

	it("auto-archives when leaving a task deferred as blocked once its turn finishes", async () => {
		const release = Promise.withResolvers<void>();
		agent.turn = async (client, sessionId) => {
			await release.promise;
			await client.sessionUpdate({
				sessionId,
				update: say(
					"## ⏸ Blocked login: waiting on #12\n\nNeeds the auth client.",
				),
			});
			return "end_turn";
		};
		const conv = await started();

		await conv.prompt("work on login", [], undefined, { person: true });
		await until(conv, "running");

		conv.move(null, "/repo", null, null, { blocked: true });
		expect(conv.state.archived).toBe(false);

		release.resolve();
		await once(conv, () => conv.state.archived);

		expect(conv.state.archived).toBe(true);
		expect(conv.state.task).toBeNull();
	});

	it("auto-archives immediately when leaving a blocked task while idle", async () => {
		const conv = await started();
		expect(conv.state.status).toBe("idle");

		conv.move(null, "/repo", null, null, { blocked: true });
		await once(conv, () => conv.state.archived);

		expect(conv.state.archived).toBe(true);
		expect(conv.state.task).toBeNull();
	});

	it("starts a fresh main-tree session with a saved transcript when the previous session's worktree is gone", async () => {
		const seen: string[] = [];
		agent.turn = async (client, sessionId, text) => {
			seen.push(text);
			if (seen.length === 1) {
				await client.sessionUpdate({
					sessionId,
					update: say("## ✅ Merged login onto main\n\nLogin now works."),
				});
			}
			return "end_turn";
		};
		const conv = await started();
		await conv.prompt("merge it", [], undefined, { person: true });
		await until(conv, "idle");

		await fs.rm("/repo-splates/login", { recursive: true });
		conv.move(null, "/repo", null, null, { merged: true });
		await until(conv, "stopped");

		await conv.prompt("fix the alignment", [], undefined, { person: true });
		await until(conv, "idle");

		expect(agent.launched.at(-1)?.cwd).toBe("/repo");
		expect(agent.resumed).toEqual([]);
		expect(seen[1]).toContain("fix the alignment");
		expect(seen[1]).toContain("previous task worktree was removed");
		const match = seen[1]?.match(/Earlier messages are in ([^:\n]+):/);
		expect(match?.[1]).toBeDefined();
		const transcript = await fs.read(match?.[1] ?? "");
		expect(transcript).toContain("merge it");
		expect(transcript).toContain("Login now works.");
		expect(transcript).not.toContain("fix the alignment");
		expect(
			conv.state.messages
				.filter((each) => each.role === "user")
				.map((each) =>
					each.parts
						.map((part) => (part.type === "text" ? part.text : ""))
						.join(""),
				),
		).toEqual(["merge it", "fix the alignment"]);

		// Once reopened in the main tree, later stops resume normally.
		await conv.stop();
		await conv.prompt("one more thing", [], undefined, { person: true });
		await until(conv, "idle");
		expect(agent.resumed).toEqual(["s1"]);
	});

	it("delivers messages queued during a merge turn in a fresh main-tree session instead of the dying worktree process", async () => {
		const release = Promise.withResolvers<void>();
		const seen: { text: string; cwd: string | undefined }[] = [];
		agent.turn = async (client, sessionId, text) => {
			seen.push({ text, cwd: agent.launched.at(-1)?.cwd });
			if (seen.length === 1) {
				await release.promise;
				await client.sessionUpdate({
					sessionId,
					update: say("## ✅ Merged login onto main\n\nLogin now works."),
				});
			}
			return "end_turn";
		};
		const conv = await started();
		await conv.prompt("merge it", [], undefined, { person: true });
		await until(conv, "running");

		await fs.rm("/repo-splates/login", { recursive: true });
		conv.move(null, "/repo", null, null, { merged: true });
		await conv.prompt("also check the spacing", [], undefined, {
			person: true,
		});
		release.resolve();
		await once(conv, () => seen.length === 2 && conv.state.status === "idle");

		expect(seen[0]?.cwd).toBe("/repo-splates/login");
		expect(seen[1]?.cwd).toBe("/repo");
		expect(seen[1]?.text).toContain("also check the spacing");
		expect(seen[1]?.text).toContain("previous task worktree was removed");
		expect(agent.resumed).toEqual([]);
		expect(conv.state.messages.some((each) => each.queued)).toBe(false);
	});

	it("tracks suspended tasks across replay and disarms archiveAfterMerge on return", async () => {
		const conv = await started();
		conv.move("signup", "/repo-splates/signup", "main", null);
		expect(conv.suspendedTasks()).toEqual(["login"]);

		await conv.log.flush();
		const reread = new Conversations(
			"/repo/.git/splates/conversations",
			[AGENT],
			{
				fs,
				timer,
				clock,
				ids: new CounterIdProvider(),
				launch: agent.launch,
			},
		);
		const replayed = await reread.find(conv.id);
		expect(replayed.suspendedTasks()).toEqual(["login"]);
		await reread.disposeAsync();

		conv.setArchiveAfterMerge(true);
		conv.move("login", "/repo-splates/login", "main", null, { returned: true });
		expect(conv.state.task).toBe("login");
		expect(conv.state.archiveAfterMerge).toBeUndefined();
		expect(conv.suspendedTasks()).toEqual([]);
		expect(conv.state.archived).toBe(false);
	});
});
