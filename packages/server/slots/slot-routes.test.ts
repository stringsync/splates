import { describe, expect, it } from "bun:test";
import { OpenPortProvider } from "core/system";
import { FakeWallClock } from "core/time/testing";
import { dev } from "../server/testing";
import { MemoryStorage } from "../storage/memory-storage";
import { Testing } from "../testing";
import { AgentSlots, SlotRoutes, type SlotsFile } from "./index";

describe("SlotRoutes", () => {
	const routes = async () => {
		const slots = new AgentSlots(
			new MemoryStorage().document<SlotsFile>("agent-slots.json"),
			new FakeWallClock(0),
			() => 3,
		);
		slots.report("/repo", 2);
		return new SlotRoutes(slots);
	};
	const patch = (value: unknown) =>
		new Request("http://localhost/api/slots", {
			method: "PATCH",
			body: JSON.stringify({ baseLimit: value }),
		});

	it("reads the slots", async () => {
		expect(await (await (await routes()).read()).json()).toEqual({
			active: 3,
			baseLimit: 8,
			effectiveLimit: 8,
			boost: 0,
			waiting: 2,
			nudge: null,
		});
	});

	it("sets the base limit, refusing one under 1", async () => {
		const slots = await routes();
		const set = await (await slots.setBase(patch(5))).json();
		expect(set).toMatchObject({ baseLimit: 5, effectiveLimit: 5 });
		expect(slots.setBase(patch(0))).rejects.toThrow();
		expect(slots.setBase(patch("6"))).rejects.toThrow();
	});

	it("boosts by 4 and reverts", async () => {
		const slots = await routes();
		await slots.boost();
		const boosted = await (await slots.boost()).json();
		expect(boosted).toMatchObject({ effectiveLimit: 16, boost: 8 });
		const reverted = await (await slots.revert()).json();
		expect(reverted).toMatchObject({ effectiveLimit: 8, boost: 0 });
	});
});

describe("the server's slot routes", () => {
	it("reads, sets, boosts and reverts the machine's agent slots", async () => {
		await using deps = await Testing.open();
		const server = await dev(deps, { ports: OpenPortProvider.any() });
		const base = `http://127.0.0.1:${server.port}`;
		const at = (path: string, init?: RequestInit) =>
			fetch(`${base}${path}`, { ...init, headers: { origin: base } }).then(
				async (response) => ({
					status: response.status,
					json: await response.json(),
				}),
			);
		try {
			expect((await at("/api/slots")).json).toEqual({
				active: 0,
				baseLimit: 8,
				effectiveLimit: 8,
				boost: 0,
				waiting: 0,
				nudge: null,
			});
			const set = await at("/api/slots", {
				method: "PATCH",
				body: JSON.stringify({ baseLimit: 3 }),
			});
			expect(set.json).toMatchObject({ baseLimit: 3, effectiveLimit: 3 });
			const refused = await at("/api/slots", {
				method: "PATCH",
				body: JSON.stringify({ baseLimit: 0 }),
			});
			expect(refused.status).toBe(400);
			const boosted = await at("/api/slots/boost", { method: "POST" });
			expect(boosted.json).toMatchObject({ boost: 4, effectiveLimit: 7 });
			expect((await at("/api/machine")).json.slots).toMatchObject({
				effectiveLimit: 7,
			});
			const reverted = await at("/api/slots/revert", { method: "POST" });
			expect(reverted.json).toMatchObject({ boost: 0, effectiveLimit: 3 });
		} finally {
			await server.disposeAsync();
		}
	});
});
