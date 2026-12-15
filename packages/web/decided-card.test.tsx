import { describe, expect, it } from "bun:test";
import { stretches } from "@splates/server/plans/browser";
import { ReplyContext } from "./card-reply";
import { DecidedCardView } from "./decided-card";
import { fireEvent, render, waitFor } from "./testing-library";

const SAMPLE = `## 🧭 Decided: Start collapsed on mobile

**Precedent:** 2026-12-13 · \`plan-decision-card\`: Kept settled cards folded to one quiet row until opened.

1. Should decision-skip cards start collapsed or expanded on mobile?
   - (a) Start collapsed as a one-line bar, opening details on tap (chosen)
   - (b) Expand inline by default like a live question card`;

function sampleCard() {
	const stretch = stretches(SAMPLE).find((each) => each.type === "decided");
	if (stretch?.type !== "decided") {
		throw new Error("Expected decided stretch");
	}
	return stretch.decided;
}

describe("DecidedCardView", () => {
	it("starts collapsed as a single-line bar, expands details, and sends an Overrule reply", async () => {
		const sent: string[] = [];
		const send = async (text: string) => {
			sent.push(text);
		};
		const card = sampleCard();
		const view = render(
			<ReplyContext
				value={{
					send,
					drafts: { read: () => "", write: () => {} },
				}}
			>
				<DecidedCardView decided={card} overruledReply={null} />
			</ReplyContext>,
		);

		expect(view.getByText(/Start collapsed on mobile/)).toBeTruthy();
		expect(
			view.queryByText(
				"Should decision-skip cards start collapsed or expanded on mobile?",
			),
		).toBeNull();

		fireEvent.click(view.getByRole("button", { name: /Decided:/i }));
		expect(
			view.getByText(
				"Should decision-skip cards start collapsed or expanded on mobile?",
			),
		).toBeTruthy();
		expect(view.getByText(/Kept settled cards folded/i)).toBeTruthy();

		fireEvent.click(view.getByRole("button", { name: "Overrule" }));
		fireEvent.click(
			view.getByRole("button", {
				name: /Expand inline by default like a live question card/i,
			}),
		);
		const note = view.getByPlaceholderText(
			/Optional note for the agent and future decisions/i,
		);
		fireEvent.change(note, {
			target: { value: "Prefer seeing evidence right away." },
		});
		fireEvent.click(view.getByRole("button", { name: "Send overrule" }));

		await waitFor(() => expect(sent).toHaveLength(1));
		const payload = sent[0] ?? "";
		expect(payload).toStartWith("Overrule: Start collapsed on mobile");
		expect(payload).toContain(
			"> **Should decision-skip cards start collapsed or expanded on mobile?**",
		);
		expect(payload).toContain(
			"- (b) Expand inline by default like a live question card",
		);
		expect(payload).toContain("Prefer seeing evidence right away.");
	});

	it("renders the overruled settled bar when a matching Overrule reply exists", () => {
		const card = sampleCard();
		const reply = `Overrule: Start collapsed on mobile

> **Should decision-skip cards start collapsed or expanded on mobile?**

- (b) Expand inline by default like a live question card`;

		const view = render(
			<DecidedCardView decided={card} overruledReply={reply} />,
		);

		expect(view.getByText(/Overruled:/i)).toBeTruthy();
		expect(
			view.getByText(/Expand inline by default like a live question card/i),
		).toBeTruthy();
	});
});
