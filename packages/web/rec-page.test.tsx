import { afterEach, describe, expect, test } from "bun:test";
import { ConversationFeed } from "./conversation-feed";
import { Dispatch } from "./dispatch";
import { Dispatching } from "./dispatching";
import { Drafts, newDraft } from "./drafts";
import { PageReadings, PageReadingsContext } from "./page-readings";
import { RecPage } from "./rec-page";
import { cleanup, fireEvent, render, waitFor, within } from "./testing-library";

const realFetch = globalThis.fetch;

describe("RecPage", () => {
	afterEach(() => {
		cleanup();
		globalThis.fetch = realFetch;
		location.hash = "";
	});

	const serve = (
		lastOutcome: unknown,
		here = true,
		sources: unknown[] = [],
	) => {
		globalThis.fetch = (async (url: string) =>
			String(url).includes("creds")
				? Response.json({ kept: [] })
				: String(url).includes("rec/name")
					? Response.json({ name: "next-name" })
					: String(url).includes("rec/sessions")
						? Response.json({
								sessions: [
									{
										name: "brave-otter",
										startedAt: Date.now(),
										length: 30,
										size: 2_000_000,
										moments: 2,
									},
								],
								totalSize: 2_000_000,
								limit: 5_000_000_000,
								policy: "",
							})
						: Response.json({
								available: true,
								host: "studio",
								here,
								status: { running: false, lastOutcome },
								sources,
							})) as unknown as typeof fetch;
	};

	test("sends the cloud logs ticked, by name, and none unticked", async () => {
		const opened: unknown[] = [];
		const answers: Record<string, () => Response> = {
			creds: () => Response.json({ kept: [] }),
			"rec/name": () => Response.json({ name: "next-name" }),
			"rec/sessions": () =>
				Response.json({ sessions: [], totalSize: 0, limit: 1, policy: "" }),
			"rec/open": () => new Response(null, { status: 204 }),
		};
		globalThis.fetch = (async (url: string, init?: RequestInit) => {
			const path = Object.keys(answers).find((each) =>
				String(url).includes(each),
			);
			opened.push(
				...(path === "rec/open" ? [JSON.parse(String(init?.body))] : []),
			);
			return (
				answers[path ?? ""]?.() ??
				Response.json({
					available: true,
					host: "studio",
					here: true,
					status: { running: false },
					sources: [],
					logs: [
						{ name: "api", label: "API (staging)", command: "x" },
						{ name: "db", command: "y" },
					],
				})
			);
		}) as unknown as typeof fetch;
		const view = render(<RecPage />);
		const api = await view.findByRole("switch", {
			name: "Fetch API (staging)",
		});
		expect(api.getAttribute("aria-checked")).toBe("false");
		await waitFor(() =>
			expect((view.getByRole("textbox") as HTMLInputElement).value).toBe(
				"next-name",
			),
		);
		fireEvent.click(api);
		fireEvent.click(view.getByRole("button", { name: "Rec" }));

		await waitFor(() => expect(opened).toHaveLength(1));
		expect((opened[0] as { logs: string[] }).logs).toEqual(["api"]);
	});

	test("shows a log source that was not fetched, with the command that fetches it again", async () => {
		location.hash = "rec/brave-otter";
		globalThis.fetch = (async () =>
			Response.json({
				name: "brave-otter",
				startedAt: 0,
				length: 30,
				size: 0,
				video: false,
				momentList: [],
				entries: [],
				stills: [],
				logs: [],
				commandLogs: [
					{ name: "api", status: "ok" },
					{
						name: "db",
						status: "failed",
						note: "the token expired",
						retry: "rec logs fetch brave-otter --source db",
					},
				],
			})) as unknown as typeof fetch;
		const view = render(<RecPage />);
		const missed = await view.findByRole("list", {
			name: "Log sources not fetched",
		});

		expect(missed.textContent).toContain(
			"db was not fetched: the token expired",
		);
		expect(missed.textContent).toContain(
			"rec logs fetch brave-otter --source db",
		);
		expect(missed.textContent).not.toContain("api");
	});

	test("reviews the recording prompt and model settings before sending", async () => {
		location.hash = "rec/brave-otter";
		const requests: string[] = [];
		globalThis.fetch = (async (url: string) => {
			requests.push(String(url));
			return Response.json({
				name: "brave-otter",
				startedAt: 0,
				length: 30,
				size: 0,
				video: false,
				momentList: [],
				entries: [],
				stills: [],
				logs: [],
			});
		}) as typeof fetch;
		const feed = new ConversationFeed();
		const drafts = new Drafts();
		drafts.write(newDraft("shop"), "Keep my notes");
		const dispatch = new Dispatch(drafts, feed, "shop", [], [], []);
		const opened: string[] = [];
		const view = render(
			<Dispatching.Provider
				value={{ dispatch, open: (address) => opened.push(address) }}
			>
				<RecPage feed={feed} />
			</Dispatching.Provider>,
		);
		fireEvent.click(
			await view.findByRole("button", { name: "Send to an agent" }),
		);
		expect(opened).toEqual(["new/auto"]);
		expect(drafts.read(newDraft("shop"))).toContain("#rec:brave-otter");
		expect(drafts.read(newDraft("shop"))).toEndWith("Keep my notes");
		expect(requests.every((url) => !url.includes("conversations"))).toBe(true);
	});

	test("opens a revisit on what rec and its history said last, and a new project on the skeleton", async () => {
		serve(undefined);
		const shown = (readings: PageReadings) =>
			render(
				<PageReadingsContext value={readings}>
					<RecPage />
				</PageReadingsContext>,
			);
		const readings = new PageReadings();
		const first = shown(readings);
		await within(first.container).findByRole("button", { name: "Rec" });
		first.unmount();
		location.hash = "#rec/history";
		const history = shown(readings);
		await within(history.container).findByText("brave-otter");
		history.unmount();

		globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
		const again = shown(readings);
		expect(within(again.container).getByText("brave-otter")).toBeTruthy();
		again.unmount();
		location.hash = "";
		const start = shown(readings);
		expect(
			within(start.container).getByRole("button", { name: "Rec" }),
		).toBeTruthy();
		start.unmount();

		const fresh = shown(new PageReadings());
		expect(within(fresh.container).getByLabelText("Loading rec")).toBeTruthy();
	});

	test("opens on the planner, with a History row and the Rec button", async () => {
		serve(undefined);
		const view = render(<RecPage />);

		const row = within(view.container).getByRole("link", { name: /^History/ });
		expect(row.getAttribute("href")).toBe("#rec/history");
		await waitFor(() => expect(row.textContent).toContain("1 session · "));
		expect(
			within(view.container).getByRole("button", { name: "Rec" }),
		).toBeTruthy();
	});

	test("one switch follows every container of a Compose project", async () => {
		serve(undefined, true, [
			{ kind: "docker", name: "api-web-1", project: "api" },
			{ kind: "docker", name: "api-db-1", project: "api" },
			{ kind: "docker", name: "lone" },
		]);
		const view = render(<RecPage />);
		const page = within(view.container);

		const group = await page.findByRole("switch", {
			name: "Follow every container in api",
		});
		expect(page.getByText("0 of 2 on")).toBeTruthy();
		fireEvent.click(group);

		await waitFor(() => expect(page.getByText("2 of 2 on")).toBeTruthy());
		expect(
			page
				.getByRole("switch", { name: "Follow api-db-1" })
				.getAttribute("aria-checked"),
		).toBe("true");
		expect(
			page
				.getByRole("switch", { name: "Follow lone" })
				.getAttribute("aria-checked"),
		).toBe("false");
	});

	test("away from the server's machine, still shows the new rec form with a note", async () => {
		serve(undefined, false);
		const view = render(<RecPage />);

		await within(view.container).findByText(/Rec records on studio/);
		expect(
			within(view.container).getByRole("button", { name: "Rec" }),
		).toBeTruthy();
	});

	test("links the saved session by name", async () => {
		serve({ status: "saved", name: "brave-otter" });
		const view = render(<RecPage />);

		const link = await within(view.container).findByRole("link", {
			name: "brave-otter",
		});
		expect(link.getAttribute("href")).toBe("#rec/brave-otter");
	});

	test("copies the saved session's reference", async () => {
		serve({ status: "saved", name: "brave-otter" });
		const copied: string[] = [];
		const previousClipboard = Object.getOwnPropertyDescriptor(
			navigator,
			"clipboard",
		);
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: { writeText: async (text: string) => void copied.push(text) },
		});
		try {
			const view = render(<RecPage />);

			fireEvent.click(
				await within(view.container).findByRole("button", {
					name: "Copy reference",
				}),
			);

			await waitFor(() => expect(copied).toEqual(["#rec:brave-otter"]));
		} finally {
			if (previousClipboard !== undefined) {
				Object.defineProperty(navigator, "clipboard", previousClipboard);
			} else {
				Reflect.deleteProperty(navigator, "clipboard");
			}
		}
	});

	test("offers a new session name once one is saved", async () => {
		serve({ status: "saved", name: "brave-otter" });
		const view = render(<RecPage />);

		await waitFor(() =>
			expect(
				(
					within(view.container).getByLabelText(
						"Session name",
					) as HTMLInputElement
				).value,
			).toBe("next-name"),
		);
	});

	test("says why a recording was not saved", async () => {
		serve({ status: "failed", reason: "disk full" });
		const view = render(<RecPage />);

		await within(view.container).findByText("Not saved");
		expect(within(view.container).getByText("disk full")).toBeTruthy();
	});
	test("once rec exits unreported, drops the recording and links its saved session", async () => {
		let polls = 0;
		globalThis.fetch = (async (url: string) =>
			String(url).includes("creds")
				? Response.json({ kept: [] })
				: String(url).includes("rec/name")
					? Response.json({ name: "next-name" })
					: String(url).includes("rec/sessions")
						? Response.json({
								sessions: [
									{
										name: "brave-otter",
										startedAt: Date.now(),
										length: 30,
										size: 2_000_000,
										moments: 2,
									},
								],
								totalSize: 2_000_000,
								limit: 5_000_000_000,
								policy: "",
							})
						: Response.json({
								available: true,
								host: "studio",
								here: true,
								status:
									polls++ === 0
										? { running: true, name: "brave-otter", recording: true }
										: { running: false },
								sources: [],
							})) as unknown as typeof fetch;
		const view = render(<RecPage />);
		const page = within(view.container);

		await page.findByRole("button", { name: "Finalize session" });
		const link = await page.findByRole(
			"link",
			{ name: "brave-otter" },
			{ timeout: 5000 },
		);
		expect(link.getAttribute("href")).toBe("#rec/brave-otter");
		expect(page.queryByRole("button", { name: "Finalize session" })).toBeNull();
	}, 10_000);

	test("auto-send starts unchecked, discloses Autopick picker when checked, and syncs to server", async () => {
		const updates: unknown[] = [];
		globalThis.fetch = (async (url: string, init?: RequestInit) => {
			if (String(url).includes("creds")) {
				return Response.json({ kept: [] });
			}
			if (String(url).includes("rec/name")) {
				return Response.json({ name: "next-name" });
			}
			if (String(url).includes("rec/sessions")) {
				return Response.json({
					sessions: [],
					totalSize: 0,
					limit: 1,
					policy: "",
				});
			}
			if (String(url).includes("rec/auto-send")) {
				const body = JSON.parse(String(init?.body)) as {
					enabled?: boolean;
					agent?: unknown;
				};
				updates.push(body);
				return Response.json({
					enabled: body.enabled ?? false,
					agent: body.agent ?? null,
					cancelled: [],
					dispatched: [],
				});
			}
			return Response.json({
				available: true,
				host: "studio",
				here: true,
				status: { running: false },
				sources: [],
				autoSend: {
					enabled: false,
					agent: null,
					cancelled: [],
					dispatched: [],
				},
			});
		}) as unknown as typeof fetch;

		const feed = new ConversationFeed();
		const drafts = new Drafts();
		const dispatch = new Dispatch(drafts, feed, "shop", [], [], []);
		const view = render(
			<Dispatching.Provider value={{ dispatch, open: () => {} }}>
				<RecPage feed={feed} />
			</Dispatching.Provider>,
		);
		const page = within(view.container);

		const checkbox = await page.findByRole("checkbox", {
			name: "Send to an agent when saved",
		});
		expect(checkbox.getAttribute("aria-checked")).toBe("false");
		expect(page.queryByRole("button", { name: "Assignee" })).toBeNull();

		fireEvent.click(checkbox);

		expect(checkbox.getAttribute("aria-checked")).toBe("true");
		const picker = await page.findByRole("button", { name: "Assignee" });
		expect(picker.textContent).toContain("Autopick");
		await waitFor(() =>
			expect(updates).toEqual([{ enabled: true, agent: null }]),
		);
	});
});
