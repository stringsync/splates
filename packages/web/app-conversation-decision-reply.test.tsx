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

	it("preselects Archive without approving for small reversible self-contained plans", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Uploads",
				messages: [message("agent", SMALL_PLAN)],
			}),
		]);
		const approve = (await view.findByRole("radio", {
			name: "Approve & merge",
		})) as HTMLInputElement;

		const reviewBox = view.getByRole("radio", {
			name: "Approve & review",
		}) as HTMLInputElement;
		const archiveBox = view.getByRole("checkbox", {
			name: "Archive after merge",
		}) as HTMLInputElement;
		expect(approve.checked).toBe(false);
		expect(reviewBox.checked).toBe(false);
		expect(archiveBox.checked).toBe(true);
		const replyLabel = view
			.getByRole("radio", { name: "Reply only" })
			.closest("label");
		expect(replyLabel?.className).not.toContain("text-warning");
		expect(view.queryByRole("button", { name: "Not yet" })).toBeNull();

		await act(async () => fireEvent.click(approve));
		expect(approve.checked).toBe(true);
		expect(reviewBox.checked).toBe(false);
		expect(archiveBox.checked).toBe(true);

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

	it("keeps archive independent and clears both choices only on returning to Reply only", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Uploads",
				messages: [message("agent", SMALL_PLAN)],
			}),
		]);
		const reply = (await view.findByRole("radio", {
			name: "Reply only",
		})) as HTMLInputElement;
		const review = view.getByRole("radio", {
			name: "Approve & review",
		}) as HTMLInputElement;
		const merge = view.getByRole("radio", {
			name: "Approve & merge",
		}) as HTMLInputElement;
		const archive = view.getByRole("checkbox", {
			name: "Archive after merge",
		}) as HTMLInputElement;
		const select = async (element: HTMLElement) =>
			act(async () => {
				fireEvent.click(element);
			});
		await select(reply);
		expect(archive.checked).toBe(true);
		await select(archive);
		expect(archive.checked).toBe(false);
		await select(archive);
		expect(reply.checked).toBe(true);
		await select(review);
		expect(archive.checked).toBe(true);
		await select(reply);
		expect(review.checked).toBe(false);
		expect(archive.checked).toBe(false);
		await select(review);
		await select(archive);
		await select(merge);
		expect(merge.checked).toBe(true);
		expect(archive.checked).toBe(true);
		await select(reply);
		expect(archive.checked).toBe(false);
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

	it("allows Archive after merge together with Approve & review and sends archiveAfterMerge=true", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Uploads",
				messages: [message("agent", SMALL_PLAN)],
			}),
		]);

		await act(async () =>
			fireEvent.click(
				await view.findByRole("radio", { name: "Approve & review" }),
			),
		);
		const approveBox = view.getByRole("radio", {
			name: "Approve & review",
		}) as HTMLInputElement;
		const archiveBox = view.getByRole("checkbox", {
			name: "Archive after merge",
		}) as HTMLInputElement;
		expect(approveBox.checked).toBe(true);
		expect(approveBox.closest("label")?.className).not.toContain(
			"text-success",
		);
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

	it("disables merging without review on Invasive plans and keeps Archive independent", async () => {
		const view = await testing.openConversations([
			conversation({
				title: "Uploads",
				messages: [message("agent", INVASIVE_PLAN)],
			}),
		]);
		const merge = (await view.findByRole("radio", {
			name: "Approve & merge",
		})) as HTMLInputElement;
		const review = view.getByRole("radio", {
			name: "Approve & review",
		}) as HTMLInputElement;
		const archiveBox = view.getByRole("checkbox", {
			name: "Archive after merge",
		}) as HTMLInputElement;
		expect(merge.disabled).toBe(true);
		expect(view.getByText("Review required for this plan")).toBeTruthy();
		await act(async () => fireEvent.click(review));
		expect(review.checked).toBe(true);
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
