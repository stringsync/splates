import { afterEach, expect, test } from "bun:test";
import type { RunState } from "@splates/server/ship";
import { SHIP_BUS } from "./ship-run-bus";
import { act, cleanup, render, waitFor } from "./testing-library";
import {
	knownActiveShip,
	useShipFailed,
	useShipRecapReady,
	useShipsRunning,
} from "./use-ships-waiting";

const realFetch = globalThis.fetch;
afterEach(() => {
	cleanup();
	globalThis.fetch = realFetch;
});

test("successful ship marks its recap until acknowledged on the server", async () => {
	serve("done");
	const view = render(<Status />);
	await waitFor(() => expect(view.getByText("recap ready")).toBeTruthy());
	expect(knownActiveShip()?.id).toBe("latest");
	const acked: RunState = {
		id: "latest",
		started: 1,
		status: "done",
		recapSeen: 200,
		notes: [],
		targets: [],
	};
	act(() => SHIP_BUS.dispatch("run", { id: acked.id, state: acked }));
	await waitFor(() => expect(view.getByText("idle")).toBeTruthy());
	expect(knownActiveShip()).toBeNull();
});

test("already-acknowledged successful ship has no recap marker", async () => {
	serve("done", 200);
	const view = render(<Status />);
	await waitFor(() => expect(view.getByText("idle")).toBeTruthy());
	expect(knownActiveShip()).toBeNull();
});

test("failed ship has no successful recap marker", async () => {
	serve("failed");
	const view = render(<Status />);
	await waitFor(() => expect(view.getByText("idle")).toBeTruthy());
});

test("a ship that stopped on a failure is flagged failed", async () => {
	serve("failed");
	const view = render(<Failed />);
	await waitFor(() => expect(view.getByText("failed")).toBeTruthy());
});

test("stopped ship has no successful recap marker", async () => {
	serve("stopped");
	const view = render(<Status />);
	await waitFor(() => expect(view.getByText("idle")).toBeTruthy());
});

test("shows the running status while a ship runs", async () => {
	serve("running");
	const view = render(<Status />);
	await waitFor(() => expect(view.getByText("running")).toBeTruthy());
	expect(knownActiveShip()?.id).toBe("latest");
});

test("updates the known active ship from live bus events between polls", async () => {
	serve("stopped");
	const view = render(<Status />);
	await waitFor(() => expect(view.getByText("idle")).toBeTruthy());
	expect(knownActiveShip()).toBeNull();
	const started: RunState = {
		id: "live-1",
		started: 1,
		status: "running",
		notes: [],
		targets: [],
	};
	act(() => SHIP_BUS.dispatch("run", { id: started.id, state: started }));
	await waitFor(() => expect(view.getByText("running")).toBeTruthy());
	expect(knownActiveShip()?.id).toBe("live-1");
});

function Status() {
	const ready = useShipRecapReady();
	const running = useShipsRunning();
	return <div>{running ? "running" : ready ? "recap ready" : "idle"}</div>;
}

function Failed() {
	return <div>{useShipFailed() ? "failed" : "fine"}</div>;
}

function serve(status: string, recapSeen?: number) {
	globalThis.fetch = (async (input: RequestInfo | URL) =>
		Response.json(
			(input instanceof Request ? input.url : String(input)).includes("waiting")
				? []
				: {
						runs: [
							{
								id: "latest",
								started: 1,
								status,
								...(recapSeen !== undefined && { recapSeen }),
							},
						],
					},
		)) as typeof fetch;
}
