import { afterEach, describe, expect, test } from "bun:test";
import type { RecOpen } from "@splates/server/rec/browser";
import { FakeTimer } from "core/time/testing";
import { RecStartController } from "./rec-start-controller";

const realFetch = globalThis.fetch;

/** Flushes pending microtasks and response JSON decoding so async fetch handlers settle. */
const flush = async () => {
	for (let i = 0; i < 4; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
};

describe("RecStartController", () => {
	afterEach(() => {
		globalThis.fetch = realFetch;
	});

	function mockServer(names: string[]) {
		const opened: RecOpen[] = [];
		let index = 0;
		globalThis.fetch = (async (url: string, init?: RequestInit) => {
			const target = String(url);
			if (target.includes("/api/rec/name")) {
				const name = names[Math.min(index++, names.length - 1)] ?? "fallback";
				return Response.json({ name });
			}
			if (target.includes("/api/rec/sessions")) {
				return Response.json({
					sessions: [],
					totalSize: 0,
					limit: 1,
					policy: "",
				});
			}
			if (target.includes("/api/rec/open")) {
				opened.push(JSON.parse(String(init?.body)) as RecOpen);
				return new Response(null, { status: 204 });
			}
			return Response.json({
				available: true,
				host: "studio",
				here: true,
				status: { running: false },
				sources: [],
			});
		}) as unknown as typeof fetch;
		return { opened };
	}

	test("marks initial suggestion as not customized and passes randomNames: true on open", async () => {
		const { opened } = mockServer(["brave-otter"]);
		const controller = new RecStartController(new FakeTimer());
		const sub = controller.start();
		try {
			await flush();
			expect(controller.name).toBe("brave-otter");
			expect(controller.nameCustomized).toBe(false);

			await controller.open();
			expect(opened).toHaveLength(1);
			expect(opened[0]).toMatchObject({
				name: "brave-otter",
				randomNames: true,
			});
		} finally {
			sub.dispose();
			controller.dispose();
		}
	});

	test("marks manual edit as customized and resets on dice re-roll or clearing", async () => {
		const { opened } = mockServer(["brave-otter", "calm-heron", "bold-lynx"]);
		const controller = new RecStartController(new FakeTimer());
		const sub = controller.start();
		try {
			await flush();
			expect(controller.name).toBe("brave-otter");
			expect(controller.nameCustomized).toBe(false);

			// Typing a custom name switches randomNames off.
			controller.setName("checkout-bug");
			expect(controller.name).toBe("checkout-bug");
			expect(controller.nameCustomized).toBe(true);
			await controller.open();
			expect(opened[0]).toMatchObject({
				name: "checkout-bug",
				randomNames: false,
			});

			// Re-rolling via suggest() restores auto-suggested state.
			controller.suggest();
			await flush();
			expect(controller.name).toBe("calm-heron");
			expect(controller.nameCustomized).toBe(false);
			await controller.open();
			expect(opened[1]).toMatchObject({
				name: "calm-heron",
				randomNames: true,
			});

			// Typing again, then clearing the input fetches a fresh suggestion and resets customized.
			controller.setName("another-bug");
			expect(controller.nameCustomized).toBe(true);
			controller.setName("");
			await flush();
			expect(controller.name).toBe("bold-lynx");
			expect(controller.nameCustomized).toBe(false);
		} finally {
			sub.dispose();
			controller.dispose();
		}
	});

	test("ignores a stale in-flight suggestion after a manual edit", async () => {
		let resolveName: ((name: string) => void) | undefined;
		globalThis.fetch = (async (url: string) => {
			if (String(url).includes("/api/rec/name")) {
				const name = await new Promise<string>((resolve) => {
					resolveName = resolve;
				});
				return Response.json({ name });
			}
			return Response.json({
				available: true,
				host: "studio",
				here: true,
				status: { running: false },
				sources: [],
			});
		}) as unknown as typeof fetch;

		const controller = new RecStartController(new FakeTimer());
		try {
			controller.suggest();
			controller.setName("my-custom-name");
			resolveName?.("stale-suggestion");
			await flush();

			expect(controller.name).toBe("my-custom-name");
			expect(controller.nameCustomized).toBe(true);
		} finally {
			controller.dispose();
		}
	});
});
