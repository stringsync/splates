import "./register-dom";
import { afterEach, describe, expect, it } from "bun:test";
import { stretches } from "@splates/server/plans";
import type { GovernorEnvelope } from "./api";
import { ReplyContext } from "./card-reply";
import { GovernorContext } from "./governor-inline";
import { PAUSE_HOLDS, pauseHoldsCopy, standing } from "./queue-controls";
import { RunCommandCard } from "./run-command-card";
import { cleanup, render } from "./testing-library";

describe("RunCommandCard", () => {
	const realFetch = globalThis.fetch;

	afterEach(() => {
		globalThis.fetch = realFetch;
		cleanup();
	});

	it("parses and renders historical Reason: busy cards cleanly, with governor note when skipBusyApprovals is active", () => {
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
			<GovernorContext
				value={governor({ mode: "active", skipBusyApprovals: true })}
			>
				<ReplyContext value={{ send: async () => {}, drafts }}>
					<RunCommandCard proposal={card.permission} />
				</ReplyContext>
			</GovernorContext>,
		);

		expect(view.getByText("bun run build")).toBeTruthy();
		expect(view.getByRole("region", { name: /This / })).toBeTruthy();
		expect(
			view.getByText(/Active governor has Skip busy asks on/),
		).toBeTruthy();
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
				<GovernorContext
					value={governor({ mode: "active", skipBusyApprovals: true })}
				>
					<ReplyContext value={{ send: async () => {}, drafts }}>
						<RunCommandCard proposal={card.permission} />
					</ReplyContext>
				</GovernorContext>,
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

describe("QueueControls copy and standing", () => {
	it("reflects active governance in Pause help copy and falls back when disabled", () => {
		expect(
			pauseHoldsCopy(governor({ mode: "active", skipBusyApprovals: true })),
		).toContain("throttles heavy work automatically");
		expect(
			pauseHoldsCopy(
				governor({ mode: "active", admission: true, skipBusyApprovals: false }),
			),
		).toContain("governor paces starts");
		expect(
			pauseHoldsCopy(governor({ mode: "observe", skipBusyApprovals: true })),
		).toBe(PAUSE_HOLDS);
		expect(pauseHoldsCopy(null)).toBe(PAUSE_HOLDS);
	});

	it("surfaces governor holds clearly in standing", () => {
		expect(
			standing({
				paused: false,
				running: 2,
				waiting: 3,
				busy: 0,
				governorHeld: 2,
			}),
		).toBe(
			"Governor holding 2 back until load drops · 2 agents running · 3 waiting · yours still start",
		);
		expect(
			standing({
				paused: false,
				running: 2,
				waiting: 1,
				busy: 1,
				governorHeld: 0,
			}),
		).toBe(
			"Machine busy, holding 1 back until its load falls · 2 agents running · 1 waiting · yours still start",
		);
	});
});

const drafts = {
	read: () => "",
	write: () => {},
};

function governor(
	overrides: {
		mode?: GovernorEnvelope["mode"];
		admission?: boolean;
		skipBusyApprovals?: boolean;
		locked?: boolean;
	} = {},
): GovernorEnvelope {
	const mode = overrides.mode ?? "active";
	return {
		settings: {
			mode,
			flags: {
				admission: overrides.admission ?? true,
				cpuPriority: true,
				memoryControl: false,
				exclusiveBenchmarks: false,
				skipBusyApprovals: overrides.skipBusyApprovals ?? true,
			},
			target: 0.85,
			lockouts: overrides.locked
				? {
						skipBusyApprovals: {
							reason: "regressed",
							at: 1000,
							detail: "regressed",
							ids: ["w1"],
						},
					}
				: {},
			overrides: { pauseUntil: null, workloads: {} },
		},
		ticks: 10,
		at: 1000,
		cpu: { smoothed: 0.5, band: "green", bandSince: 1000, overFor: 0 },
		memory: {
			state: "normal",
			since: 1000,
			why: null,
			draining: false,
			reclaimed: [],
			offered: [],
		},
		held: [],
		lowered: [],
		overrides: { pauseUntil: null, workloads: {} },
		lastStart: null,
		mode,
		holdout: null,
		breaker: { tripped: false, last: null, trips: 0 },
		cost: 0.001,
		health: null,
		triage: [],
	} as unknown as GovernorEnvelope;
}
