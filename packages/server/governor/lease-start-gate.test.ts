import { describe, expect, it } from "bun:test";
import { AdmissionGate } from "./admission";
import { LeaseStartGate } from "./lease-start-gate";

const START = {
	id: "conversation:a",
	label: "Automation a",
	class: "normal" as const,
	task: null,
};

describe("LeaseStartGate", () => {
	it("holds every automatic start while a lease holds the machine, and passes to admission otherwise", () => {
		let hold: { reason: string; since: number } | null = {
			reason: "waiting for benchmark: vexml render",
			since: 5,
		};
		const admission = new AdmissionGate({
			governing: () => false,
			now: () => 10,
		});
		const gate = new LeaseStartGate(admission, () => hold);
		expect(gate.ask(START)).toEqual({
			admitted: false,
			reason: "waits on the governor: waiting for benchmark: vexml render",
			memory: false,
			since: 5,
		});
		hold = null;
		expect(gate.ask(START)).toEqual({ admitted: true });
	});

	it("tells waiting starts to ask again on its own changes and admission's", () => {
		const admission = new AdmissionGate({
			governing: () => true,
			now: () => 10,
		});
		const gate = new LeaseStartGate(admission, () => null);
		let changes = 0;
		gate.events.on("changed", () => changes++);
		gate.changed();
		gate.ask(START);
		expect(changes).toBeGreaterThanOrEqual(2);
		gate.dispose();
	});
});
