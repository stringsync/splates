import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { planApprovalDefaults } from "./plan-decision";
import {
	act,
	cleanup,
	conversation,
	fireEvent,
	message,
	Testing,
	waitFor,
} from "./testing";

describe("planApprovalDefaults", () => {
	it("defaults small, reversible, self-contained plans without watch-out tags to archive", () => {
		expect(planApprovalDefaults(SMALL_PLAN)).toEqual({
			reviewRequired: null,
			review: false,
			archive: true,
		});
		expect(
			planApprovalDefaults(`${SMALL_PLAN}\n- Breaking: changes API response.`),
		).toEqual({
			reviewRequired: null,
			review: false,
			archive: false,
		});
		expect(
			planApprovalDefaults(
				"**Tags:**\n- Reversible: ok.\n- Medium: several files.\n- Self-contained: isolated.",
			),
		).toEqual({
			reviewRequired: null,
			review: false,
			archive: false,
		});
	});

	it("locks review on for One-way and Invasive plans and turns archive off", () => {
		expect(planApprovalDefaults(INVASIVE_PLAN)).toEqual({
			reviewRequired: "invasive",
			review: true,
			archive: false,
		});
		expect(
			planApprovalDefaults(
				"**Tags:**\n- One-way: migrates rows.\n- Small: one script.\n- Self-contained: isolated.",
			),
		).toEqual({
			reviewRequired: "one-way",
			review: true,
			archive: false,
		});
	});
});

describe("App's plan decision replies", () => {
	let testing: Testing;

	beforeEach(() => {
		testing = new Testing();
	});

	afterEach(() => {
		cleanup();
		testing.dispose();
	});

	const replied = (reply: string, extras?: { archiveAfterMerge?: true }) =>
		conversation({
			title: "Uploads",
			...extras,
			messages: [message("agent", PLAN), message("user", reply)],
		});

	it("shows a bare approval only as the plan card's folded line", async () => {
		const view = await testing.openConversations([
			replied("Approve: Retry uploads\nPlan from 2026-11-26T12:00:00.000Z"),
		]);
		const line = await view.findByText("Plan approved");
		const mark = line.closest("p")?.querySelector(".lucide-check");
		expect(mark?.getAttribute("class")).toContain("text-success");
		expect(view.queryByText(/Plan from/)).toBeNull();
		expect(view.queryByText(/Approve: Retry uploads/)).toBeNull();
	});

	it("shows archiving after merge on the folded line while armed", async () => {
		const view = await testing.openConversations([
			replied("Approve: Retry uploads\nPlan from 2026-11-26T12:00:00.000Z", {
				archiveAfterMerge: true,
			}),
		]);
		expect(
			await view.findByText("Plan approved, archiving after merge"),
		).toBeTruthy();
	});

	it.each(["Not yet", "Request changes"])(
		"shows only the note %s carries",
		async (said) => {
			const view = await testing.openConversations([
				replied(
					`${said}: Retry uploads\nPlan from 2026-11-26T12:00:00.000Z\n\nRetry twice.`,
				),
			]);
			await view.findByText("Retry twice.");
			const line = view.getByText("Plan not yet approved").closest("p");
			const pencil = line?.querySelector(".lucide-pencil");
			expect(pencil).not.toBeNull();
			expect(pencil?.getAttribute("class")).not.toContain("text-");
			expect(view.queryByText(/Plan from/)).toBeNull();
			expect(
				view.queryByText(`${said}: Retry uploads`, { exact: false }),
			).toBeNull();
		},
	);

	it("keeps a bare Approve typed by hand", async () => {
		const view = await testing.openConversations([replied("Approve")]);
		expect(await view.findByText("Approve")).toBeTruthy();
	});

	it("shows Review and Archive checkboxes upfront under Approve, preselecting Archive for small reversible self-contained plans", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Uploads",
				messages: [message("agent", SMALL_PLAN)],
			}),
		]);
		// The plan is a page of its own; its decision is the step after it.
		await act(async () =>
			fireEvent.click(
				await view.findByRole("button", { name: "plan decision" }),
			),
		);
		const approve = (await view.findByRole("checkbox", {
			name: "Approve",
		})) as HTMLInputElement;
		// Always visible before Approve is checked, with tag defaults already reflected.
		const reviewBox = view.getByRole("checkbox", {
			name: "Review before merge",
		}) as HTMLInputElement;
		const archiveBox = view.getByRole("checkbox", {
			name: "Archive after merge",
		}) as HTMLInputElement;
		expect(approve.checked).toBe(false);
		expect(reviewBox.checked).toBe(false);
		expect(archiveBox.checked).toBe(true);
		expect(view.queryByRole("button", { name: "Not yet" })).toBeNull();
		expect(view.getByText("Optional")).toBeTruthy();

		await act(async () => fireEvent.click(approve));
		expect(approve.checked).toBe(true);
		expect(reviewBox.checked).toBe(false);
		expect(archiveBox.checked).toBe(true);

		// Advancing to Review & send shows Approve & archive and sends archiveAfterMerge=true.
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: /^Next$/ })),
		);
		expect(
			view.getByRole("button", { name: /Plan decision: Approve & archive/ }),
		).toBeTruthy();
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Send" })),
		);

		await waitFor(() =>
			expect(testing.posted("/api/conversations/c1/prompt")).toHaveLength(1),
		);
		const [sent] = testing.posted("/api/conversations/c1/prompt") as {
			body: { text: string; archiveAfterMerge?: string };
		}[];
		expect(sent?.body.text).toContain("Approve: Retry uploads");
		expect(sent?.body.archiveAfterMerge).toBe("true");
	});

	it("auto-checks Approve in one tap when clicking Review before merge or Archive after merge while unchecked", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Uploads",
				messages: [message("agent", PLAN)],
			}),
		]);
		// The plan is a page of its own; its decision is the step after it.
		await act(async () =>
			fireEvent.click(
				await view.findByRole("button", { name: "plan decision" }),
			),
		);
		const approve = (await view.findByRole("checkbox", {
			name: "Approve",
		})) as HTMLInputElement;
		const reviewBox = view.getByRole("checkbox", {
			name: "Review before merge",
		}) as HTMLInputElement;
		const archiveBox = view.getByRole("checkbox", {
			name: "Archive after merge",
		}) as HTMLInputElement;
		expect(approve.checked).toBe(false);
		expect(reviewBox.checked).toBe(false);
		expect(archiveBox.checked).toBe(false);

		// Clicking Review before merge checks both Approve and Review before merge in one tap.
		await act(async () => fireEvent.click(reviewBox));
		expect(approve.checked).toBe(true);
		expect(reviewBox.checked).toBe(true);

		// Unchecking Approve leaves it optional again; clicking Archive after merge checks both Approve and Archive.
		await act(async () => fireEvent.click(approve));
		expect(approve.checked).toBe(false);
		await act(async () => fireEvent.click(archiveBox));
		expect(approve.checked).toBe(true);
		expect(archiveBox.checked).toBe(true);
	});

	it("shows the archive-after-merge banner with Don't archive while armed and sends PUT to disarm it", async () => {
		const view = await testing.openConversations([
			replied("Approve: Retry uploads\nPlan from 2026-11-26T12:00:00.000Z", {
				archiveAfterMerge: true,
			}),
		]);
		const banner = await waitFor(() => {
			const el = view.container.ownerDocument.querySelector(
				'[data-slot="archive-after-merge-banner"]',
			);
			expect(el).not.toBeNull();
			return el as HTMLElement;
		});
		expect(banner.textContent).toContain("Archiving after merge.");
		expect(banner.textContent).toContain(
			"This conversation will archive once the task merges.",
		);
		const stop = view.getByRole("button", { name: "Don't archive" });
		await act(async () => fireEvent.click(stop));
		await waitFor(() =>
			expect(
				testing.posted("/api/conversations/c1/archive-after-merge"),
			).toEqual([{ method: "PUT", body: { armed: false } }]),
		);
		await testing.say(
			replied("Approve: Retry uploads\nPlan from 2026-11-26T12:00:00.000Z"),
		);
		await waitFor(() =>
			expect(
				view.container.ownerDocument.querySelector(
					'[data-slot="archive-after-merge-banner"]',
				),
			).toBeNull(),
		);
		expect(view.getByText("Plan approved")).toBeTruthy();
	});

	it("hides the archive-after-merge banner when not armed or already archived", async () => {
		const view = await testing.openConversations([], null);
		await testing.say(
			conversation({
				title: "Archived armed",
				archived: true,
				archiveAfterMerge: true,
				messages: [message("agent", PLAN)],
			}),
		);
		await act(async () => {
			location.hash = "#conversations/c1";
			window.dispatchEvent(new HashChangeEvent("hashchange"));
		});
		await view.findByText("This conversation is archived.");
		expect(
			view.container.ownerDocument.querySelector(
				'[data-slot="archive-after-merge-banner"]',
			),
		).toBeNull();
	});

	it("allows Archive after merge together with Review before merge and sends archiveAfterMerge=true", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Uploads",
				messages: [message("agent", SMALL_PLAN)],
			}),
		]);
		// The plan is a page of its own; its decision is the step after it.
		await act(async () =>
			fireEvent.click(
				await view.findByRole("button", { name: "plan decision" }),
			),
		);
		// One tap on Review before merge checks Approve and Review while keeping Archive preselected.
		await act(async () =>
			fireEvent.click(
				await view.findByRole("checkbox", { name: "Review before merge" }),
			),
		);
		const approveBox = view.getByRole("checkbox", {
			name: "Approve",
		}) as HTMLInputElement;
		const archiveBox = view.getByRole("checkbox", {
			name: "Archive after merge",
		}) as HTMLInputElement;
		expect(approveBox.checked).toBe(true);
		expect(archiveBox.checked).toBe(true);
		expect(archiveBox.disabled).toBe(false);

		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: /^Next$/ })),
		);
		expect(
			view.getByRole("button", {
				name: /Plan decision: Approve, review & archive/,
			}),
		).toBeTruthy();
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Send" })),
		);

		await waitFor(() =>
			expect(testing.posted("/api/conversations/c1/prompt")).toHaveLength(1),
		);
		const [sent] = testing.posted("/api/conversations/c1/prompt") as {
			body: { text: string; archiveAfterMerge?: string };
		}[];
		expect(sent?.body.text).toContain("Approve & review: Retry uploads");
		expect(sent?.body.archiveAfterMerge).toBe("true");
	});

	it("locks Review before merge on for Invasive plans with a badge while keeping Archive toggleable", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Uploads",
				messages: [message("agent", INVASIVE_PLAN)],
			}),
		]);
		// The plan is a page of its own; its decision is the step after it.
		await act(async () =>
			fireEvent.click(
				await view.findByRole("button", { name: "plan decision" }),
			),
		);
		const reviewBox = (await view.findByRole("checkbox", {
			name: "Review before merge",
		})) as HTMLInputElement;
		const archiveBox = view.getByRole("checkbox", {
			name: "Archive after merge",
		}) as HTMLInputElement;
		expect(view.getByText("Required by Invasive")).toBeTruthy();
		expect(reviewBox.checked).toBe(true);
		await act(async () =>
			fireEvent.click(view.getByRole("checkbox", { name: "Approve" })),
		);
		expect(reviewBox.checked).toBe(true);
		expect(reviewBox.disabled).toBe(true);
		expect(archiveBox.checked).toBe(false);
		expect(archiveBox.disabled).toBe(false);
		await act(async () => fireEvent.click(archiveBox));
		expect(archiveBox.checked).toBe(true);
	});
});

const PLAN = "## 📝 Plan: Retry uploads\n\nRetry once.";

const SMALL_PLAN = [
	"## 📝 Plan: Retry uploads",
	"",
	"**Goal:** Retry transient scan failures.",
	"",
	"**Tags:**",
	"- Reversible: clean revert.",
	"- Small: bounded retry helper.",
	"- Self-contained: leaves upload flow alone.",
	"- Server: scan worker.",
].join("\n");

const INVASIVE_PLAN = [
	"## 📝 Plan: Rewrite uploads",
	"",
	"**Goal:** Rework the upload pipeline.",
	"",
	"**Tags:**",
	"- Reversible: clean revert.",
	"- Small: tight rewrite.",
	"- Invasive: touches shared pipeline.",
	"- Server: upload worker.",
].join("\n");
