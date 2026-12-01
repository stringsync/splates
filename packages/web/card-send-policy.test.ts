import { describe, expect, it } from "bun:test";
import {
	type CardSendInput,
	cardSendPolicy,
	toggleDecision,
} from "./card-send-policy";

const base = (overrides: Partial<CardSendInput> = {}): CardSendInput => ({
	live: true,
	pending: false,
	decidePlan: false,
	approved: false,
	unansweredPlan: false,
	empty: true,
	taking: false,
	answering: false,
	...overrides,
});

describe("toggleDecision", () => {
	it("picks an unselected choice, switches to another, and undoes the picked one", () => {
		expect(toggleDecision(null, "approve")).toBe("approve");
		expect(toggleDecision("approve", "revise")).toBe("revise");
		expect(toggleDecision("approve", "approve")).toBeNull();
	});
});

describe("cardSendPolicy", () => {
	it("disables Send on an empty question card unless dictation is taking", () => {
		expect(cardSendPolicy(base())).toMatchObject({
			canSubmit: false,
			canSend: false,
			disabled: true,
			label: "Send",
		});
		expect(cardSendPolicy(base({ taking: true }))).toMatchObject({
			canSubmit: false,
			canSend: true,
			disabled: false,
		});
		expect(cardSendPolicy(base({ empty: false }))).toMatchObject({
			canSubmit: true,
			canSend: true,
			disabled: false,
		});
	});

	it("labels ACP form cards Answer and disables while pending or not live", () => {
		expect(
			cardSendPolicy(base({ empty: false, answering: true })),
		).toMatchObject({
			disabled: false,
			label: "Answer",
		});
		expect(cardSendPolicy(base({ empty: false, pending: true }))).toMatchObject(
			{
				canSubmit: false,
				canSend: false,
				disabled: true,
				pending: true,
			},
		);
		expect(cardSendPolicy(base({ empty: false, live: false }))).toMatchObject({
			canSubmit: false,
			canSend: false,
			disabled: true,
		});
	});

	it("makes plan approval optional when replies exist and blocks approval while questions are unanswered", () => {
		// Unchecked and empty: nothing to send yet unless dictation is taking.
		expect(cardSendPolicy(base({ decidePlan: true }))).toMatchObject({
			canApprove: true,
			blockedApproval: false,
			canSubmit: false,
			canSend: false,
			disabled: true,
		});
		expect(
			cardSendPolicy(base({ decidePlan: true, taking: true })),
		).toMatchObject({
			canApprove: true,
			blockedApproval: false,
			canSubmit: false,
			canSend: true,
			disabled: false,
		});
		// Unchecked with answers or a note: sends without approving even if some questions are unanswered.
		expect(
			cardSendPolicy(
				base({ decidePlan: true, empty: false, unansweredPlan: true }),
			),
		).toMatchObject({
			canApprove: false,
			blockedApproval: false,
			canSubmit: true,
			canSend: true,
			disabled: false,
		});
		// Checked Approve sends even when empty (a plan with no questions or notes).
		expect(
			cardSendPolicy(base({ decidePlan: true, approved: true })),
		).toMatchObject({
			canApprove: true,
			blockedApproval: false,
			canSubmit: true,
			canSend: true,
			disabled: false,
		});
		// Checked Approve with unanswered plan questions stays blocked even while dictating.
		expect(
			cardSendPolicy(
				base({
					decidePlan: true,
					approved: true,
					unansweredPlan: true,
					empty: false,
					taking: true,
				}),
			),
		).toMatchObject({
			canApprove: false,
			blockedApproval: true,
			canSubmit: false,
			canSend: false,
			disabled: true,
		});
	});
});
