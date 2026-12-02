import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import type { Artifact, ArtifactVersion } from "@splates/server/artifacts";
import type { Event } from "@splates/server/records";
import { workTimeline } from "./drivers-testing";
import {
	act,
	cleanup,
	fireEvent,
	resize,
	second,
	Testing,
	turn,
	typeIn,
	waitFor,
	within,
} from "./testing";

/** The lines of the quiet events in the thread's opened work timeline. */
function quietLines(thread: HTMLElement): HTMLElement[] {
	return [
		...workTimeline(thread).querySelectorAll<HTMLElement>(
			'[data-slot="quiet-event"]',
		),
	];
}

describe("App's artifacts", () => {
	let testing: Testing;
	/** Each link the page followed, as its address and the name it downloads under. */
	let followed: { href: string; download: string }[];
	let click: { mockRestore(): void };

	beforeEach(() => {
		testing = new Testing();
		followed = [];
		click = spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
			function (this: HTMLAnchorElement) {
				followed.push({ href: this.href, download: this.download });
			},
		);
	});

	afterEach(() => {
		click.mockRestore();
		cleanup();
		testing.dispose();
		resize(1024, 768);
	});

	/** The page open on conversation c1 keeping `artifacts`, after `events`. */
	const opened = async (artifacts: Artifact[], events: Event[] = []) => {
		const view = await testing.openConversations([
			{ ...turn(["Done."]), artifacts, events },
		]);
		return {
			view,
			thread: await waitFor(() => view.getByRole("region", { name: "Tests" })),
		};
	};

	it("draws non-HTML adds and removes as quiet events in the work timeline, opening the version named", async () => {
		const { thread } = await opened(
			[artifact("notes.csv", [version(1), version(2)])],
			[
				added(1, "notes.csv", 1),
				added(2, "notes.csv", 2),
				removed(3, "notes.csv", 2),
				{ ...added(4, "big.png", 1), reason: "too_large" },
			],
		);

		const lines = await waitFor(() => {
			const found = quietLines(thread);
			expect(found).toHaveLength(4);
			return found;
		});
		expect(lines.map((line) => line.textContent)).toEqual([
			"Addednotes.csv",
			"Addednotes.csv(v2)",
			"Removednotes.csv",
			"artifact add: too_large",
		]);
		await act(async () =>
			fireEvent.click(
				within(lines[1] as HTMLElement).getByRole("button", {
					name: "notes.csv",
				}),
			),
		);
		expect(followed).toEqual([
			{
				href: expect.stringContaining(
					"/api/conversations/c1/artifacts/notes.csv/2",
				),
				download: "notes.csv",
			},
		]);
	});

	it("renders HTML artifacts inline as an open sandboxed frame (folding same-turn updates), whatever Inline previews says, collapsing to a single-line bar", async () => {
		const { view, thread } = await opened(
			[
				artifact("pricing-sim.html", [
					{
						...version(1, 300, "text/html"),
						title: "Pricing Draft",
					},
					{
						...version(2, 4096, "text/html"),
						title: "Pricing & Margin Simulator",
					},
				]),
			],
			[added(1, "pricing-sim.html", 1), added(2, "pricing-sim.html", 2)],
		);

		// Open by default: one framed card for v2 (v1 folded), with labelled footer actions.
		const card = await waitFor(() =>
			within(thread).getByRole("region", { name: "pricing-sim.html v2" }),
		);
		expect(thread.querySelectorAll("iframe")).toHaveLength(1);
		const frame = within(card).getByTitle("pricing-sim.html v2");
		expect(frame.tagName).toBe("IFRAME");
		expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
		expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
		expect(frame.getAttribute("loading")).toBe("lazy");
		expect(frame.getAttribute("src")).toContain(
			"/api/conversations/c1/artifacts/pricing-sim.html/2",
		);
		expect(
			within(card).getByRole("link", { name: "New tab" }).getAttribute("href"),
		).toContain("/api/conversations/c1/artifacts/pricing-sim.html/2");

		// The Inline previews toggle governs images only: the frame stays open either way.
		const toggle = within(
			view.getByRole("navigation", { name: "actions" }),
		).getByRole("button", { name: /^Inline previews/ });
		await act(async () => fireEvent.click(toggle));
		expect(
			within(thread).getByRole("region", { name: "pricing-sim.html v2" }),
		).toBeTruthy();
		await act(async () => fireEvent.click(toggle));
		expect(
			within(thread).getByRole("region", { name: "pricing-sim.html v2" }),
		).toBeTruthy();

		// Collapse unmounts the iframe and leaves a bar that opens fullscreen.
		await act(async () =>
			fireEvent.click(
				within(
					within(thread).getByRole("region", { name: "pricing-sim.html v2" }),
				).getByRole("button", { name: "Collapse" }),
			),
		);
		expect(thread.querySelectorAll("iframe")).toHaveLength(0);
		const bar = within(thread).getByRole("button", {
			name: "Open pricing-sim.html v2",
		});
		expect(bar.textContent).toContain("Pricing & Margin Simulator");
		expect(bar.textContent).toContain("v2 · 4 KB");
		await act(async () => fireEvent.click(bar));
		await waitFor(() =>
			view.getByRole("dialog", { name: "pricing-sim.html v2" }),
		);
	});

	it("renders auto-captured Markdown HTML embeds inline and deduplicates matching artifact events", async () => {
		const view = await testing.openConversations([
			{
				...turn(["See ![Simulator](#splates-artifact=sim.html/1)"]),
				artifacts: [
					artifact("sim.html", [
						{ ...version(1, 2048, "text/html"), title: "Simulator" },
					]),
				],
				events: [added(1, "sim.html", 1)],
			},
		]);
		const thread = await waitFor(() =>
			view.getByRole("region", { name: "Tests" }),
		);
		const cards = await waitFor(() => {
			const found = within(thread).getAllByRole("region", {
				name: "sim.html",
			});
			expect(found).toHaveLength(1);
			return found;
		});
		expect(cards[0]?.textContent).toContain("Simulator");
		expect(thread.querySelectorAll("iframe")).toHaveLength(1);
	});

	it("shows a non-openable placeholder when an inline HTML artifact's bytes are gone", async () => {
		const { thread } = await opened(
			[
				artifact("gone.html", [
					{
						...version(1, 512, "text/html"),
						title: "Expired Page",
						gone: { at: second(5), why: "evicted" },
					},
				]),
			],
			[added(1, "gone.html", 1)],
		);
		const status = await waitFor(() =>
			within(thread).getByRole("status", { name: "gone.html unavailable" }),
		);
		expect(status.textContent).toContain("Expired Page");
		expect(status.textContent).toContain("evicted for space");
		expect(thread.querySelectorAll("iframe")).toHaveLength(0);
	});

	it("lists the artifacts it keeps beside the thread, each opening its current version", async () => {
		const { view } = await opened([
			artifact("report.html", [version(1, 300), version(2, 4096)]),
			artifact("shot.png", [version(1, 3 * 1024 * 1024)]),
		]);

		const card = view.getByRole("region", { name: "artifacts" });
		const listed = within(card).getByRole("list", { name: "listed artifacts" });
		expect(
			within(listed)
				.getAllByRole("listitem")
				.map((row) => row.textContent),
		).toEqual(["report.htmlv2 · 4 KBDelete", "shot.png3.0 MBDelete"]);
		await act(async () =>
			fireEvent.click(
				within(listed).getByRole("button", { name: "report.html v2" }),
			),
		);
		expect(followed.map((each) => each.href)).toEqual([
			expect.stringContaining("/artifacts/report.html/2"),
		]);
	});

	it("keeps removed artifacts and replaced versions behind a Removed row, a gone one a placeholder", async () => {
		const { view } = await opened([
			artifact("report.html", [
				{ ...version(1, 300), gone: { at: second(5), why: "evicted" } },
				version(2, 500),
			]),
			{ ...artifact("old.png", [version(1, 2048)]), removedAt: second(6) },
		]);

		const card = view.getByRole("region", { name: "artifacts" });
		expect(
			within(card).queryByRole("list", { name: "removed artifacts" }),
		).toBe(null);
		await act(async () =>
			fireEvent.click(within(card).getByRole("button", { name: "Removed 2" })),
		);
		const hidden = within(card).getByRole("list", {
			name: "removed artifacts",
		});
		expect(
			within(hidden)
				.getAllByRole("listitem")
				.map((row) => row.textContent?.replace(/\d+\w ago/, "ago")),
		).toEqual([
			"report.htmlevicted for space agov1 · 300 B",
			"old.pngv1 · 2 KBDelete",
		]);
		// The gone one has nothing to open; the removed one still opens.
		const [gone] = within(hidden).getAllByRole("listitem");
		expect(within(gone as HTMLElement).queryByRole("button")).toBeNull();
		await act(async () =>
			fireEvent.click(
				within(hidden).getByRole("button", { name: "old.png v1" }),
			),
		);
		expect(followed.map((each) => each.href)).toEqual([
			expect.stringContaining("/artifacts/old.png/1"),
		]);
		// Toggling, so one row serves to open and close the shelf.
		await act(async () =>
			fireEvent.click(within(card).getByRole("button", { name: "Removed 2" })),
		);
		expect(
			within(card).queryByRole("list", { name: "removed artifacts" }),
		).toBeNull();
	});

	it("deletes a version's bytes after a confirm on its row, and not a gone one", async () => {
		const { view } = await opened([
			artifact("report.html", [
				{ ...version(1, 300), gone: { at: second(5), why: "evicted" } },
				version(2, 500),
			]),
		]);
		const card = view.getByRole("region", { name: "artifacts" });
		expect(
			within(card).queryByRole("button", { name: /Delete .*v1/ }),
		).toBeNull();

		const button = within(card).getByRole("button", {
			name: "Delete report.html v2",
		});
		await act(async () => fireEvent.click(button));
		expect(
			testing.posted("/api/conversations/c1/artifacts/report.html/2"),
		).toEqual([]);
		expect(button.textContent).toBe("Delete?");
		testing.holdWrites();
		await act(async () => fireEvent.click(button));
		// Pending, not deleted, while the server has yet to say.
		expect(button.textContent).toBe("Deleting");
		expect(
			testing.posted("/api/conversations/c1/artifacts/report.html/2"),
		).toEqual([{ method: "DELETE", body: {} }]);
	});

	it("says a version was not deleted when the server refuses, why on hover", async () => {
		const { view } = await opened([
			artifact("report.html", [version(1, 300), version(2, 500)]),
		]);
		testing.refuseWrites = { reason: "not_found", message: "no version 2" };
		const card = view.getByRole("region", { name: "artifacts" });
		const button = within(card).getByRole("button", {
			name: "Delete report.html v2",
		});

		await act(async () => fireEvent.click(button));
		await act(async () => fireEvent.click(button));

		await waitFor(() => expect(button.textContent).toBe("Not deleted"));
		expect(button.getAttribute("title")).toBe("no version 2");
	});

	it("opens a page in a sandboxed frame that may run scripts and nothing more", async () => {
		const { view } = await opened([
			artifact("report.html", [
				version(1, 10, "text/html"),
				version(2, 10, "text/html"),
			]),
		]);

		const card = view.getByRole("region", { name: "artifacts" });
		await act(async () =>
			fireEvent.click(
				within(card).getByRole("button", { name: "report.html v2" }),
			),
		);
		const viewer = await waitFor(() =>
			view.getByRole("dialog", { name: "report.html v2" }),
		);
		const frame = within(viewer).getByTitle("report.html v2");
		expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
		expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
		expect(frame.getAttribute("src")).toContain(
			"/api/conversations/c1/artifacts/report.html/2",
		);
		expect(followed).toEqual([]);
		await act(async () =>
			fireEvent.click(within(viewer).getByRole("button", { name: "close" })),
		);
		await waitFor(() =>
			expect(view.queryByRole("dialog", { name: "report.html v2" })).toBeNull(),
		);
	});

	it("closes an HTML preview when the sandboxed iframe forwards Escape", async () => {
		const { view } = await opened([
			artifact("report.html", [version(1, 10, "text/html")]),
		]);

		const card = view.getByRole("region", { name: "artifacts" });
		await act(async () =>
			fireEvent.click(
				within(card).getByRole("button", { name: "report.html" }),
			),
		);
		const viewer = await waitFor(() =>
			view.getByRole("dialog", { name: "report.html" }),
		);
		const frame = within(viewer).getByTitle("report.html") as HTMLIFrameElement;

		// Unrelated sources are ignored.
		await act(async () => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: { splates: "escape" },
					source: window,
				}),
			);
		});
		expect(view.getByRole("dialog", { name: "report.html" })).toBeTruthy();

		// Escape forwarded from the preview's own iframe closes the lightbox.
		await act(async () => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: { splates: "escape" },
					source: frame.contentWindow,
				}),
			);
		});
		await waitFor(() =>
			expect(view.queryByRole("dialog", { name: "report.html" })).toBeNull(),
		);
	});

	it("renders a standalone Do you approve question as an ordinary question with no plan tile or approval footer", async () => {
		const view = await testing.openConversations([
			{
				...turn([
					[
						"1. Do you approve a users.last_seen column?",
						"   Plan: plan.html",
						"   - (a) Yes, approve it",
						"   - (b) No",
					].join("\n"),
				]),
				artifacts: [artifact("plan.html", [version(1, 10, "text/html")])],
			},
		]);

		await waitFor(() =>
			view.getByText("Do you approve a users.last_seen column?"),
		);
		expect(view.queryByRole("button", { name: "open plan" })).toBeNull();
		expect(view.queryByText("No full plan")).toBeNull();
		expect(view.queryByText("Request full plan")).toBeNull();
		expect(view.queryByRole("button", { name: "Approve" })).toBeNull();
		expect(view.getByRole("button", { name: "Send" })).toBeTruthy();
	});

	const planned = turn([
		[
			"## 📝 Plan: rename the Stop button",
			"",
			"### Approach",
			"",
			"Rename it Pause.",
			"",
			"1. Do you approve renaming the Stop button?",
			"   - (a) Yes, approve it",
			"   - (b) No",
		].join("\n"),
	]);
	it("renders each plan field as its own labelled section, the Goal leading", async () => {
		const view = await testing.openConversations([
			turn([
				[
					"## 📝 Plan: try a cheaper lineup",
					"",
					"**Goal:** Find cells that can use a cheaper lineup.",
					"**After:** Some tasks start one lineup down.",
					"**Approach:** Record `holdout: true` on the outcome.",
					"**Hard to undo:** A migration records the outcome.",
					"",
					"1. Do you approve trying a cheaper lineup?",
					"   - (a) Yes, approve it",
					"   - (b) No",
				].join("\n"),
			]),
		]);

		await waitFor(() => view.getByText("Awaiting approval"));
		expect(
			["Goal", "After", "Approach", "Hard to undo"].map(
				(label) => view.queryByRole("region", { name: label }) !== null,
			),
		).toEqual([true, true, true, true]);
		expect(view.getByRole("region", { name: "Goal" }).textContent).toContain(
			"Find cells that can use a cheaper lineup.",
		);
		expect(view.getByText("holdout: true").tagName).toBe("CODE");
	});

	it("lists a plan's tags with their reasons under Goal and Details", async () => {
		const view = await testing.openConversations([
			turn([
				[
					"## 📝 Plan: run the evals one at a time",
					"",
					"**Goal:** Run each eval once with a short report.",
					"**Details:**",
					"- `run` plays each eval once on one agent.",
					"**Tags:**",
					"- Clean revert: nothing is stored, so nothing is left behind",
					"- Medium: one command reworked",
					"- Targeted: adjusts the eval runner without touching other commands",
					"- Evals",
					"",
					"1. Should a bare `run` run every eval?",
					"   - (a) No (chosen)",
					"   - (b) Yes",
				].join("\n"),
			]),
		]);

		await waitFor(() => view.getByText("Awaiting approval"));
		const tags = view.getByRole("region", { name: "Tags" });
		const items = [...tags.querySelectorAll("li")].map((li) => li.textContent);
		expect(items).toEqual([
			"Clean revertnothing is stored, so nothing is left behind",
			"Mediumone command reworked",
			"Targetedadjusts the eval runner without touching other commands",
			"Evals",
		]);
		expect(tags.querySelectorAll("li svg")).toHaveLength(4);
		expect(view.getByRole("region", { name: "Details" }).textContent).toContain(
			"plays each eval once on one agent.",
		);
	});

	const prompts = () =>
		testing
			.posted("/api/conversations/c1/prompt")
			.map((post) => (post.body as { text: string }).text);

	it("ends a plan card with its approval question asked as an ordinary question, with no Approved checkbox and no Approve, Reject or full-plan buttons", async () => {
		const view = await testing.openConversations([planned]);

		await waitFor(() => view.getByText("Plan", { selector: "span" }));
		expect(view.queryByText("Plan: rename the Stop button")).toBeNull();
		expect(view.getByText("Awaiting approval")).toBeTruthy();
		expect(view.getByText("Rename it Pause.")).toBeTruthy();
		// The plan is a page of its own, so the approval is not on it.
		expect(
			view.queryByText("Do you approve renaming the Stop button?"),
		).toBeNull();
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: /^Next$/ })),
		);
		expect(view.queryByText("Rename it Pause.")).toBeNull();
		expect(
			view.getByText("Do you approve renaming the Stop button?"),
		).toBeTruthy();
		expect(view.queryByRole("checkbox", { name: "Approved" })).toBeNull();
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: /^Next$/ })),
		);
		expect(view.getByText("Anything else?")).toBeTruthy();
		expect(view.queryByText("Request a full plan")).toBeNull();
		expect(
			view.queryAllByRole("button", {
				name: /^(Approve|Reject|Request full plan)$/,
			}),
		).toEqual([]);
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Send" })),
		);
		expect(prompts()).toEqual([]);
	});

	it("approves when Yes is picked and sent", async () => {
		const view = await testing.openConversations([planned]);

		await waitFor(() => view.getByRole("button", { name: /^Next$/ }));
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: /^Next$/ })),
		);
		const yes = view.getByRole("button", { name: /Yes, approve it/ });
		await act(async () => fireEvent.click(yes));
		expect(prompts()).toEqual([]);
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: /^Next$/ })),
		);
		const send = view.getByRole("button", { name: "Send" });
		expect(send.className).not.toContain("bg-success");
		await act(async () => fireEvent.click(send));

		await waitFor(() => expect(prompts()).toHaveLength(1));
		expect(prompts()[0]).toBe(
			"> **Do you approve renaming the Stop button?**\n\n- (a) Yes, approve it",
		);
	});

	it("sends a note without approving while the approval question is unanswered", async () => {
		const view = await testing.openConversations([planned]);

		await waitFor(() => view.getByRole("button", { name: /^Next$/ }));
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: /^Next$/ })),
		);
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: /^Next$/ })),
		);
		const box = view.getByRole("textbox", { name: "Anything else" });
		await typeIn(box, "Call it Hold instead.");
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: /^(Send|Answer)$/ })),
		);

		await waitFor(() => expect(prompts()).toHaveLength(1));
		expect(prompts()[0]).toContain("Call it Hold instead.");
		expect(prompts()[0]).not.toContain("Yes, approve it");
	});

	it("opens an image, recording, or HTML page in the unified lightbox among the others beside it, and downloads anything else", async () => {
		const { view } = await opened([
			artifact("a.png", [version(1, 10, "image/png")]),
			artifact("notes.pdf", [version(1, 10, "application/pdf")]),
			artifact("run.mp4", [version(1, 10, "video/mp4")]),
			artifact("page.html", [version(1, 10, "text/html")]),
			{
				...artifact("old.png", [version(1, 10, "image/png")]),
				removedAt: second(9),
			},
		]);

		const card = view.getByRole("region", { name: "artifacts" });
		await act(async () =>
			fireEvent.click(within(card).getByRole("button", { name: "run.mp4" })),
		);
		const lightbox = await waitFor(() =>
			view.getByRole("dialog", { name: "run.mp4" }),
		);
		expect(lightbox.querySelector("video")?.getAttribute("src")).toContain(
			"/artifacts/run.mp4/1",
		);
		// The listed images, recordings, and HTML pages, the removed one apart.
		expect(within(lightbox).getByText("2 of 3")).toBeTruthy();
		await act(async () =>
			fireEvent.click(within(lightbox).getByRole("button", { name: "next" })),
		);
		const htmlView = await waitFor(() =>
			view.getByRole("dialog", { name: "page.html" }),
		);
		expect(within(htmlView).getByTitle("page.html").tagName).toBe("IFRAME");
		await act(async () =>
			fireEvent.click(within(htmlView).getByRole("button", { name: "next" })),
		);
		await waitFor(() => view.getByRole("dialog", { name: "a.png" }));
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "close" })),
		);

		await act(async () =>
			fireEvent.click(within(card).getByRole("button", { name: "notes.pdf" })),
		);
		expect(followed).toEqual([
			{
				href: expect.stringContaining("/artifacts/notes.pdf/1"),
				download: "notes.pdf",
			},
		]);

		await act(async () =>
			fireEvent.click(within(card).getByRole("button", { name: "Removed 1" })),
		);
		await act(async () =>
			fireEvent.click(within(card).getByRole("button", { name: "old.png v1" })),
		);
		const removed = await waitFor(() =>
			view.getByRole("dialog", { name: "old.png v1" }),
		);
		expect(within(removed).queryByText(/of \d/)).toBeNull();
	});

	it("opens an artifact's chip in a line in its viewer", async () => {
		const { thread } = await opened(
			[artifact("shot.png", [version(1, 10, "image/png")])],
			[added(1, "shot.png", 1)],
		);
		const line = await waitFor(() => {
			const [found] = quietLines(thread);
			expect(found).toBeDefined();
			return found as HTMLElement;
		});
		await act(async () =>
			fireEvent.click(within(line).getByRole("button", { name: "shot.png" })),
		);
		await waitFor(() =>
			within(document.body).getByRole("dialog", { name: "shot.png" }),
		);
		expect(followed).toEqual([]);
	});

	it("shows no card while it keeps no artifacts", async () => {
		const { view } = await opened([]);
		expect(view.queryByRole("region", { name: "artifacts" })).toBeNull();
	});

	it("opens the artifacts on a phone from the widgets in its header", async () => {
		resize(390, 844);
		const { view } = await opened([artifact("shot.png", [version(1, 10)])]);
		const widgets = view.getByRole("region", { name: "widgets" });
		expect(widgets.inert).toBe(true);
		await act(async () =>
			fireEvent.click(view.getByRole("button", { name: "Widgets" })),
		);
		expect(widgets.inert).toBe(false);
		await act(async () =>
			fireEvent.click(
				within(widgets).getByRole("button", { name: "shot.png" }),
			),
		);
		expect(followed.map((each) => each.download)).toEqual(["shot.png"]);
	});
});

/** An artifact listed at the last of `versions`. */
function artifact(name: string, versions: ArtifactVersion[]): Artifact {
	return {
		name,
		current: versions.length,
		versions,
		removedAt: null,
	};
}

/** Version `number` of an artifact, `bytes` long of `mimeType`, its bytes kept. */
function version(
	number: number,
	bytes = 100,
	mimeType = "application/octet-stream",
): ArtifactVersion {
	return {
		version: number,
		file: `id${number}`,
		mimeType,
		bytes,
		addedAt: second(number),
		gone: null,
	};
}

/** A `splates artifact add` at `secs` that made `version` of `name`. */
function added(secs: number, name: string, version: number): Event {
	return {
		id: `add${secs}`,
		at: second(secs),
		action: "artifact add",
		task: "alpha",
		reason: null,
		conversation: "c1",
		name,
		version,
		bytes: 100,
	};
}

/** A `splates artifact remove` at `secs` of `name`, current at `version`. */
function removed(secs: number, name: string, version: number): Event {
	return {
		id: `remove${secs}`,
		at: second(secs),
		action: "artifact remove",
		task: "alpha",
		reason: null,
		conversation: "c1",
		name,
		version,
	};
}
