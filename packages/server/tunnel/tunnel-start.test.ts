import { describe, expect, it } from "bun:test";
import { MemoryLogger } from "core/log";
import { FakePs } from "core/system/testing";
import { ServerTunnel } from "./server-tunnel";
import { FakeTunnelProvider } from "./testing";

describe("startTunnel", () => {
	const host = "splates.example.com";

	it("runs the provider at the url and stops it when disposed", async () => {
		const provider = new FakeTunnelProvider();
		const run = await new ServerTunnel({
			ps: new FakePs(),
			log: new MemoryLogger(),
		}).start({ host, provider }, "http://localhost:4269");
		await run?.disposeAsync();

		expect(provider.getCalls()).toEqual([
			`run ${host} http://localhost:4269`,
			`stop ${host}`,
		]);
	});

	it("logs a provider that is not ready, and runs nothing", async () => {
		const provider = new FakeTunnelProvider();
		provider.notReady("nope is not installed");
		const log = new MemoryLogger();

		const run = await new ServerTunnel({ ps: new FakePs(), log }).start(
			{ host, provider },
			"http://x",
		);

		expect(run).toBeNull();
		expect(provider.getCalls()).toEqual([]);
		expect(JSON.stringify(log.entries)).toContain("nope is not installed");
	});
});
