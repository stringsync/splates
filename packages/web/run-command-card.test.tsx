import "./register-dom";
import { afterEach, describe, expect, it } from "bun:test";
import { stretches } from "@splates/server/plans";
import { ReplyContext } from "./card-reply";
import { RunCommandCard } from "./run-command-card";
import { cleanup, render } from "./testing-library";

describe("RunCommandCard", () => {
	const realFetch = globalThis.fetch;

	afterEach(() => {
		globalThis.fetch = realFetch;
		cleanup();
	});

	it("parses and renders historical Reason: busy cards cleanly", () => {
		globalThis.fetch = Object.assign(
			async () =>
				Response.json({
					kind: "Mac",
					cpu: 0.92,
					memory: 0.5,
					load: 10,
					cores: 16,
					temperature: null,
					splates: null,
					queue: [],
				}),
			{ preconnect: () => {} },
		) as typeof fetch;

		const parsed = stretches(
			"## 🔐 Permission: run command: build the web app\n\n`bun run build`\n\nReason: busy\n\nAsking because the machine is busy (CPU 92%).",
		);
		const card = parsed.find((each) => each.type === "permission");
		expect(card?.type).toBe("permission");
		if (card?.type !== "permission") {
			return;
		}
		expect(card.permission.reason).toBe("busy");

		const view = render(
			<ReplyContext value={{ send: async () => {}, drafts }}>
				<RunCommandCard proposal={card.permission} />
			</ReplyContext>,
		);

		expect(view.getByText("bun run build")).toBeTruthy();
		expect(view.getByRole("region", { name: /This / })).toBeTruthy();
		expect(view.getByRole("button", { name: "Allow" })).toBeTruthy();
		expect(view.getByRole("button", { name: "Deny" })).toBeTruthy();
	});

	it.each([
		["risk", "rm -rf dist", "Deletes build artifacts."],
		["cost", "bun run paid-eval", "Spends API tokens."],
	])(
		"requires explicit approval for Reason: %s without polling machine load",
		(reason, command, body) => {
			let fetched = 0;
			globalThis.fetch = Object.assign(
				async () => {
					fetched += 1;
					return new Response("unexpected", { status: 500 });
				},
				{ preconnect: () => {} },
			) as typeof fetch;

			const parsed = stretches(
				`## 🔐 Permission: run command: check ${reason}\n\n\`${command}\`\n\nReason: ${reason}\n\n${body}`,
			);
			const card = parsed.find((each) => each.type === "permission");
			expect(card?.type).toBe("permission");
			if (card?.type !== "permission") {
				return;
			}
			expect(card.permission.reason).toBe(reason);

			const view = render(
				<ReplyContext value={{ send: async () => {}, drafts }}>
					<RunCommandCard proposal={card.permission} />
				</ReplyContext>,
			);

			expect(view.getByText(command)).toBeTruthy();
			expect(view.queryByRole("region", { name: /This / })).toBeNull();
			expect(view.queryByText(/Skip busy asks/)).toBeNull();
			expect(view.getByRole("button", { name: "Allow" })).toBeTruthy();
			expect(view.getByRole("button", { name: "Deny" })).toBeTruthy();
			expect(fetched).toBe(0);
		},
	);
});

const drafts = {
	read: () => "",
	write: () => {},
};
