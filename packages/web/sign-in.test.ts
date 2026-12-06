import { beforeEach, describe, expect, test } from "bun:test";
import { Duration } from "core/time";
import { FakeWallClock } from "core/time/testing";
import { SignIn } from "./sign-in";

describe("SignIn", () => {
	let clock: FakeWallClock;
	let mode: "opaqueredirect" | "ok" | "down" | "access-403" | "other-403";
	let calls: number;
	let signIn: SignIn;

	beforeEach(() => {
		clock = new FakeWallClock(1_000_000);
		mode = "opaqueredirect";
		calls = 0;
		signIn = new SignIn({
			clock,
			fetcher: async () => {
				calls++;
				if (mode === "down") {
					throw new TypeError("offline");
				}
				if (mode === "opaqueredirect") {
					return { type: "opaqueredirect", ok: false, status: 0 } as Response;
				}
				if (mode === "access-403") {
					return new Response(
						JSON.stringify({
							reason: "forbidden",
							message: "the Cloudflare Access token failed: expired",
						}),
						{ status: 403 },
					);
				}
				if (mode === "other-403") {
					return new Response(null, { status: 403 });
				}
				return new Response("", { status: 200 });
			},
		});
	});

	test("marks signedOut on Access redirect without reloading, and clears when signed in again", async () => {
		let changes = 0;
		signIn.events.on("changed", () => void changes++);

		expect(await signIn.check({ force: true })).toBe(true);
		expect(signIn.signedOut).toBe(true);
		expect(changes).toBe(1);

		mode = "ok";
		expect(await signIn.check()).toBe(false);
		expect(signIn.signedOut).toBe(false);
		expect(changes).toBe(2);
	});

	test("leaves signedOut unchanged when the network fails or an unrelated 403 arrives", async () => {
		mode = "down";
		expect(await signIn.check({ force: true })).toBe(false);
		expect(signIn.signedOut).toBe(false);

		mode = "other-403";
		expect(await signIn.check({ force: true })).toBe(false);
		expect(signIn.signedOut).toBe(false);

		mode = "opaqueredirect";
		expect(await signIn.check({ force: true })).toBe(true);
		mode = "down";
		expect(await signIn.check({ force: true })).toBe(true);
		expect(signIn.signedOut).toBe(true);
	});

	test("throttles routine checks while signed in, but probes immediately when forced or already signed out", async () => {
		mode = "ok";
		await signIn.check();
		expect(calls).toBe(1);

		clock.advance(Duration.secs(5));
		await signIn.check();
		expect(calls).toBe(1);

		await signIn.check({ force: true });
		expect(calls).toBe(2);

		clock.advance(Duration.secs(11));
		mode = "opaqueredirect";
		await signIn.check();
		expect(calls).toBe(3);
		expect(signIn.signedOut).toBe(true);

		mode = "ok";
		await signIn.check();
		expect(calls).toBe(4);
		expect(signIn.signedOut).toBe(false);
	});

	test("detects Cloudflare Access 403 refusals and clears on ok responses via observe", async () => {
		signIn.observe(
			new Response(
				JSON.stringify({
					reason: "forbidden",
					message: "no Cloudflare Access token came with the request",
				}),
				{ status: 403, headers: { "content-type": "application/json" } },
			),
		);
		await Bun.sleep(0);
		expect(signIn.signedOut).toBe(true);

		signIn.observe(new Response("ok", { status: 200 }));
		expect(signIn.signedOut).toBe(false);
	});
});
