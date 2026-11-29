import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Dispatcher } from "core/events";
import { Testing } from "../testing";
import { AgentCheckouts } from "./agent-checkouts";
import { AutomationCheckouts } from "./automation-checkouts";

describe("AgentCheckouts", () => {
	let env: Testing;

	beforeEach(async () => {
		env = await Testing.open();
	});

	afterEach(() => env.disposeAsync());

	function conversations(live: Set<string>) {
		const dispatcher = new Dispatcher<{ changed: string; removed: string }>();
		return {
			dispatcher,
			events: dispatcher.events,
			live: async (id: string) => live.has(id),
		};
	}

	it("sweeps checkouts of conversations no longer live at start, and removes one as its conversation is archived or removed", async () => {
		const checkouts = new AutomationCheckouts(
			env.git,
			env.ps,
			env.config.worktreeRoot,
			null,
			{ branch: "main", remote: null },
		);
		await checkouts.ready("archived-while-down");
		await checkouts.ready("still-live");
		const live = new Set(["still-live", "new"]);
		const errors: unknown[] = [];
		const followed = conversations(live);
		const agents = new AgentCheckouts(checkouts, followed, (error) =>
			errors.push(error),
		);
		await agents.start();
		expect((await checkouts.names()).sort()).toEqual(["still-live"]);

		await agents.ready("new");
		followed.dispatcher.dispatch("changed", "new");
		await agents.idle();
		expect((await checkouts.names()).sort()).toEqual(["new", "still-live"]);

		live.delete("new");
		followed.dispatcher.dispatch("changed", "new");
		await agents.idle();
		expect(await checkouts.names()).toEqual(["still-live"]);

		followed.dispatcher.dispatch("removed", "still-live");
		await agents.idle();
		expect(await checkouts.names()).toEqual([]);
		expect(errors).toEqual([]);
		agents.dispose();
	});
});
