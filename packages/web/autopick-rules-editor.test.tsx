import "./testing-dom";
import { afterEach, describe, expect, it } from "bun:test";
import type {
	AutopickRules,
	AutopickRulesView,
} from "@splates/server/autopick";
import { DEFAULT_RULES } from "@splates/server/autopick/browser";
import { routedTo } from "@splates/server/autopick/testing";
import { RulesEditorView } from "./autopick-rules-editor";
import { RulesEditor, type RulesStore } from "./rules-editor";
import { act, cleanup, fireEvent, render, within } from "./testing";

afterEach(cleanup);

describe("RulesEditorView Plan limits", () => {
	it("edits normal cap, before-reset window, before-reset cap, and pace slack via presets and custom input", async () => {
		const store = new FakeRulesStore();
		const editor = new RulesEditor(store);
		const view = render(<RulesEditorView editor={editor} />);

		const section = await view.findByRole("region", { name: "Plan limits" });
		const applyButton = view.getByRole("button", { name: "Apply settings" });
		expect(applyButton.hasAttribute("disabled")).toBe(true);

		// Change Normal stopping cap to 85% and Before-reset stopping cap to 100%.
		const normalGroup = within(section).getByRole("group", {
			name: "Normal stopping cap",
		});
		await act(async () =>
			fireEvent.click(within(normalGroup).getByLabelText("85%")),
		);
		expect(applyButton.hasAttribute("disabled")).toBe(false);

		const beforeResetCap = within(section).getByRole("group", {
			name: "Before-reset stopping cap",
		});
		await act(async () =>
			fireEvent.click(within(beforeResetCap).getByLabelText("100%")),
		);
		expect(
			within(section).getByRole("img", {
				name: "Normal cap 85%, before-reset cap 100%, 0% kept",
			}),
		).toBeTruthy();

		// Select Custom on Before-reset window and enter 20%.
		const leadGroup = within(section).getByRole("group", {
			name: "Before-reset window",
		});
		await act(async () =>
			fireEvent.click(within(leadGroup).getByLabelText("Custom")),
		);
		const customLead = within(section).getByLabelText(
			"Custom before-reset window",
		);
		await act(async () =>
			fireEvent.change(customLead, { target: { value: "20" } }),
		);
		expect(editor.draft.expiring).toEqual({ on: true, lead: 0.2, spent: 1 });

		// Apply settings persists pace and expiring changes.
		await act(async () => fireEvent.click(applyButton));
		expect(store.saved).toHaveLength(1);
		expect(store.saved[0]?.pace?.spent).toBe(0.85);
		expect(store.saved[0]?.expiring).toEqual({ on: true, lead: 0.2, spent: 1 });
		expect(applyButton.hasAttribute("disabled")).toBe(true);

		// Turning Before-reset window Off disables Before-reset stopping cap.
		await act(async () =>
			fireEvent.click(within(leadGroup).getByLabelText("Off")),
		);
		expect(beforeResetCap.hasAttribute("disabled")).toBe(true);
		expect(editor.draft.expiring?.on).toBe(false);
	});
});

const VIEW: AutopickRulesView = {
	rules: {
		...routedTo([{ agent: "claude", model: "opus", effort: "high" }], "main"),
		pace: { on: true, slack: 0.1, spent: 0.95 },
		expiring: { on: true, lead: 0.15, spent: 0.95 },
	},
	problem: null,
	agents: [
		{
			id: "claude",
			name: "Claude",
			models: [{ id: "opus", name: "Opus" }],
			efforts: ["low", "medium", "high"],
		},
	],
};

describe("RulesEditor revisits", () => {
	it("opens on the rules last read, and keeps an edit made before the next read lands", async () => {
		const last = { view: null as AutopickRulesView | null };
		await new RulesEditor(new FakeRulesStore(), last).load();

		let answer = (_: AutopickRulesView) => {};
		const fake = new FakeRulesStore();
		const slow: RulesStore = {
			read: () => new Promise((resolve) => (answer = resolve)),
			save: (rules) => fake.save(rules),
			reset: () => fake.reset(),
		};
		const again = new RulesEditor(slow, last);
		expect(again.saved).toEqual(VIEW.rules);
		const loading = again.load();
		again.setPercent(12);
		answer(VIEW);
		await loading;
		expect(again.percent).toBe(12);
		expect(again.dirty).toBe(true);

		expect(new RulesEditor(slow).saved).toBeNull();
	});
});

class FakeRulesStore implements RulesStore {
	readonly saved: AutopickRules[] = [];

	async read(): Promise<AutopickRulesView> {
		return VIEW;
	}

	async save(rules: AutopickRules): Promise<AutopickRulesView> {
		this.saved.push(rules);
		return { ...VIEW, rules };
	}

	async reset(): Promise<AutopickRulesView> {
		return { ...VIEW, rules: DEFAULT_RULES };
	}
}
