import { describe, expect, it } from "bun:test";
import { MemoryLogger } from "core/log";
import { Exit } from "../exit";
import { BUILD_HEADER } from "./build";
import { HostGate } from "./host-gate";

describe("HostGate build header", () => {
	const request = () =>
		new Request("http://localhost/api/snapshot", {
			headers: { host: "localhost" },
		});

	it("stamps x-splates-build on guarded responses and handled errors", async () => {
		const gate = new HostGate([], new MemoryLogger(), null, "build-abc");
		const ok = await gate.guarded(async () => Response.json({ ok: true }))(
			request(),
		);
		expect(ok.headers.get(BUILD_HEADER)).toBe("build-abc");

		const failed = await gate.guarded(async () => {
			throw new Exit("not_found", "missing");
		})(request());
		expect(failed.status).toBe(404);
		expect(failed.headers.get(BUILD_HEADER)).toBe("build-abc");
	});

	it("omits the build header when no build is configured", async () => {
		const gate = new HostGate([], new MemoryLogger());
		const response = await gate.guarded(async () =>
			Response.json({ ok: true }),
		)(request());
		expect(response.headers.get(BUILD_HEADER)).toBeNull();
	});
});
