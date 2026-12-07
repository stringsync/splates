import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { PageReadings, PageReadingsContext } from "./page-readings";
import { SHIP_BUS } from "./ship-run-bus";
import { ShipsPage } from "./ships-page";
import { cleanup, fireEvent, render, waitFor, within } from "./testing-library";
import { TopBarFrame } from "./top-bar";
import { useShipFailed } from "./use-ships-waiting";

const realFetch = globalThis.fetch;

const plan = (name: string, bump?: "patch" | "minor" | "major") => ({
	command: "bin/x ship",
	plan: { name, ...(bump ? { bump } : {}), dependencies: [], steps: [] },
});

describe("ShipsPage", () => {
	beforeEach(() => {
		// A run URL from an earlier test tells the history listener to ignore Back.
		history.replaceState(null, "", "#ships");
	});

	afterEach(() => {
		cleanup();
		globalThis.fetch = realFetch;
	});

	const serve = (listing: unknown) => {
		globalThis.fetch = (async () =>
			Response.json(listing)) as unknown as typeof fetch;
	};

	test("opens a revisit on the last targets, and a new project on the skeleton", async () => {
		serve({ targets: [plan("@stringsync/mdom", "patch")], errors: [] });
		const shown = (readings: PageReadings) =>
			render(
				<PageReadingsContext value={readings}>
					<ShipsPage />
				</PageReadingsContext>,
			);
		const readings = new PageReadings();
		const first = shown(readings);
		expect(await first.findByText("@stringsync/mdom")).toBeTruthy();
		first.unmount();

		globalThis.fetch = (async (url: string) =>
			String(url).includes("/runs")
				? Response.json([])
				: new Promise(() => {})) as unknown as typeof fetch;
		const again = shown(readings);
		expect(await again.findByText("@stringsync/mdom")).toBeTruthy();
		again.unmount();

		const fresh = shown(new PageReadings());
		expect(await fresh.findByLabelText("reading the targets")).toBeTruthy();
	});

	test("lists every target flat, a deploy marked, and Next waits on a pick", async () => {
		serve({
			targets: [plan("@stringsync/mdom", "patch"), plan("net-staging")],
			errors: [],
		});
		const view = render(<ShipsPage />);
		expect(await view.findByText("@stringsync/mdom")).toBeTruthy();
		expect(view.getByText("deploy")).toBeTruthy();
		expect(view.queryByRole("combobox", { name: /bump/ })).toBeNull();
		const next = view.getByRole("button", { name: "Next" });
		expect(next.hasAttribute("disabled")).toBe(true);

		fireEvent.click(view.getByRole("checkbox", { name: "net-staging" }));
		await waitFor(() => expect(next.hasAttribute("disabled")).toBe(false));
		expect(view.queryByRole("combobox", { name: /bump/ })).toBeNull();
	});

	test("a picked package offers patch, minor and major, its own bump chosen", async () => {
		serve({
			targets: [
				plan("@stringsync/mdom", "minor"),
				plan("@stringsync/vexml", "patch"),
			],
			errors: [],
		});
		const view = render(<ShipsPage />);
		fireEvent.click(
			await view.findByRole("checkbox", { name: "@stringsync/mdom" }),
		);
		// Tapping the name picks the line too.
		fireEvent.click(view.getByText("@stringsync/vexml"));

		const mdom = (await view.findByRole("combobox", {
			name: "@stringsync/mdom's bump",
		})) as HTMLSelectElement;
		expect(mdom.value).toBe("minor");

		fireEvent.change(mdom, { target: { value: "major" } });
		await waitFor(() => expect(mdom.value).toBe("major"));
		const vexml = view.getByRole("combobox", {
			name: "@stringsync/vexml's bump",
		}) as HTMLSelectElement;
		expect(vexml.value).toBe("patch");

		fireEvent.click(view.getByRole("checkbox", { name: "@stringsync/mdom" }));
		await waitFor(() =>
			expect(
				view.queryByRole("combobox", { name: "@stringsync/mdom's bump" }),
			).toBeNull(),
		);
	});

	test("lists the targets before the unshipped counts come, then shows each", async () => {
		let count: (counts: unknown) => void = () => {};
		const counted = new Promise<unknown>((resolve) => {
			count = resolve;
		});
		globalThis.fetch = (async (url: string) =>
			String(url).includes("/api/ship/unshipped")
				? Response.json(await counted)
				: Response.json({
						targets: [plan("@stringsync/mdom", "patch"), plan("net-staging")],
						errors: [],
					})) as unknown as typeof fetch;
		const view = render(<ShipsPage />);
		expect(await view.findByText("@stringsync/mdom")).toBeTruthy();
		expect(view.queryByText(/since last ship/)).toBeNull();
		fireEvent.click(view.getByRole("checkbox", { name: "net-staging" }));
		const next = view.getByRole("button", { name: "Next" });
		await waitFor(() => expect(next.hasAttribute("disabled")).toBe(false));

		count({ "@stringsync/mdom": 3, "net-staging": 1 });
		expect(await view.findByText(/3 commits since last ship/)).toBeTruthy();
	});

	test("a count that fails leaves the targets without counts", async () => {
		globalThis.fetch = (async (url: string) =>
			String(url).includes("/api/ship/unshipped")
				? new Response("boom", { status: 500 })
				: Response.json({
						targets: [plan("@stringsync/mdom", "patch")],
						errors: [],
					})) as unknown as typeof fetch;
		const view = render(<ShipsPage />);
		expect(await view.findByText("@stringsync/mdom")).toBeTruthy();
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(view.queryByText(/since last ship/)).toBeNull();
		expect(view.queryByText(/boom/)).toBeNull();
	});

	test("shows each target's current version once read, without holding the targets", async () => {
		let read: (versions: unknown) => void = () => {};
		const versions = new Promise<unknown>((resolve) => {
			read = resolve;
		});
		globalThis.fetch = (async (url: string) =>
			String(url).includes("/api/ship/current")
				? Response.json(await versions)
				: Response.json({
						targets: [plan("@stringsync/mdom", "patch"), plan("net-staging")],
						errors: [],
					})) as unknown as typeof fetch;
		const view = render(<ShipsPage />);
		expect(await view.findByText("@stringsync/mdom")).toBeTruthy();
		expect(view.queryByText(/current /)).toBeNull();
		fireEvent.click(view.getByRole("checkbox", { name: "net-staging" }));
		const next = view.getByRole("button", { name: "Next" });
		await waitFor(() => expect(next.hasAttribute("disabled")).toBe(false));

		read({ "@stringsync/mdom": "1.4.2" });
		expect(await view.findByText(/current 1\.4\.2/)).toBeTruthy();
	});

	test("a current version that fails to read leaves the targets without one", async () => {
		globalThis.fetch = (async (url: string) =>
			String(url).includes("/api/ship/current")
				? new Response("boom", { status: 500 })
				: Response.json({
						targets: [plan("@stringsync/mdom", "patch")],
						errors: [],
					})) as unknown as typeof fetch;
		const view = render(<ShipsPage />);
		expect(await view.findByText("@stringsync/mdom")).toBeTruthy();
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(view.queryByText(/current /)).toBeNull();
		expect(view.queryByText(/boom/)).toBeNull();
	});

	test("a command that failed shows its error beside the targets", async () => {
		serve({
			targets: [plan("@stringsync/mdom", "patch")],
			errors: [{ command: "bin/net ship", error: "exited 1" }],
		});
		const view = render(<ShipsPage />);
		expect(await view.findByText("@stringsync/mdom")).toBeTruthy();
		expect(view.getByText(/exited 1/)).toBeTruthy();
	});

	/** Serves `listing` for the targets and answers each plan with `compose` of its picks. */
	const serveFlow = (
		listing: unknown,
		compose: (picks: { name: string; bump?: string }[]) => unknown,
	) => {
		const asked: unknown[] = [];
		globalThis.fetch = (async (url: string, init?: RequestInit) => {
			if (String(url).includes("/api/ship/plan")) {
				const { picks } = JSON.parse(String(init?.body));
				asked.push(picks);
				return Response.json(compose(picks));
			}
			return Response.json(listing);
		}) as unknown as typeof fetch;
		return asked;
	};

	const composed = (
		waves: string[][],
		offered: { name: string; for: string[] }[] = [],
	) => ({
		waves,
		targets: waves.flat().map((name) => ({
			name,
			command: "bin/x ship",
			dependencies: [],
			steps: [
				{ id: "test", does: `Test ${name}` },
				{ id: "publish", does: `Publish ${name}`, dependencies: ["test"] },
			],
			waves: [["test"], ["publish"]],
		})),
		offered,
		errors: [],
	});

	test("Needed first offers each dependency, added at its bump unless skipped", async () => {
		const asked = serveFlow(
			{
				targets: [
					plan("@stringsync/mdom", "patch"),
					plan("net-staging"),
					plan("s2s-staging"),
				],
				errors: [],
			},
			(picks) =>
				picks.length === 1
					? composed(
							[["s2s-staging"]],
							[
								{ name: "@stringsync/mdom", for: ["s2s-staging"] },
								{ name: "net-staging", for: ["s2s-staging"] },
							],
						)
					: composed([
							picks.slice(0, -1).map((pick) => pick.name),
							["s2s-staging"],
						]),
		);
		const view = render(<ShipsPage />);
		fireEvent.click(await view.findByRole("checkbox", { name: "s2s-staging" }));
		fireEvent.click(view.getByRole("button", { name: "Next" }));

		await view.findByRole("checkbox", {
			name: "@stringsync/mdom",
		});
		expect(view.getAllByText(/s2s-staging depends on it/)).toHaveLength(2);
		fireEvent.change(
			view.getByRole("combobox", { name: "@stringsync/mdom's bump" }),
			{ target: { value: "minor" } },
		);
		const net = view.getByRole("checkbox", { name: "net-staging" });
		fireEvent.click(net);
		await waitFor(() => expect(net.getAttribute("aria-checked")).toBe("false"));
		expect(
			view
				.getByRole("checkbox", { name: "@stringsync/mdom" })
				.getAttribute("aria-checked"),
		).toBe("true");
		fireEvent.click(view.getByRole("button", { name: "Next" }));

		expect(await view.findByText("Review")).toBeTruthy();
		expect(asked[1]).toEqual([
			{ name: "@stringsync/mdom", bump: "minor" },
			{ name: "s2s-staging" },
		]);
		const first = view.getByRole("region", { name: "Group 1" });
		expect(
			within(first).getByRole("article", { name: "@stringsync/mdom" }),
		).toBeTruthy();
		expect(view.getByRole("region", { name: "Group 2" })).toBeTruthy();

		fireEvent.click(view.getByRole("button", { name: "Needed first" }));
		expect(await view.findByText("Needed first")).toBeTruthy();
		expect(
			view.getByText(/Your picks depend on unshipped changes here/),
		).toBeTruthy();
	});

	test("Review shows the groups in order, parallel ones together, with no Needed first when nothing is", async () => {
		serveFlow(
			{
				targets: [plan("@stringsync/mdom", "patch"), plan("net-staging")],
				errors: [],
			},
			() => composed([["@stringsync/mdom", "net-staging"]]),
		);
		const view = render(<ShipsPage />);
		fireEvent.click(await view.findByRole("checkbox", { name: "net-staging" }));
		fireEvent.click(view.getByRole("checkbox", { name: "@stringsync/mdom" }));
		fireEvent.click(view.getByRole("button", { name: "Next" }));

		const group = await view.findByRole("region", { name: "Group 1" });
		expect(within(group).getByText(/2 at the same time/)).toBeTruthy();
		const net = within(group).getByRole("article", { name: "net-staging" });
		expect(net.querySelectorAll("li")).toHaveLength(0);

		fireEvent.click(view.getByRole("button", { name: "Ships" }));
		expect(
			await view.findByRole(
				"checkbox",
				{ name: "net-staging" },
				{ timeout: 25_000 },
			),
		).toBeTruthy();
	}, 60_000);

	test("the browser's Back moves one screen at a time", async () => {
		serveFlow({ targets: [plan("net-staging")], errors: [] }, () =>
			composed([["net-staging"]]),
		);
		const view = render(<ShipsPage />);
		fireEvent.click(await view.findByRole("checkbox", { name: "net-staging" }));
		fireEvent.click(view.getByRole("button", { name: "Next" }));
		expect(await view.findByText("Review")).toBeTruthy();

		history.back();
		expect(
			await view.findByRole("checkbox", { name: "net-staging" }),
		).toBeTruthy();
	}, 30_000);

	test("Approve stays on the run it opened when the browser reports the move before its state", async () => {
		const running = {
			id: "run-1",
			started: 1,
			status: "running",
			notes: [],
			targets: [{ name: "net-staging", steps: [] }],
		};
		const routes: Record<string, (init?: RequestInit) => Response> = {
			"/api/ship/plan": () => Response.json(composed([["net-staging"]])),
			"/api/ship/runs?status=running": () => Response.json({ runs: [] }),
			"/api/ship/runs?limit=1": () => Response.json({ runs: [] }),
			"/api/ship/runs": (init) =>
				init?.method === "POST"
					? Response.json(running, { status: 201 })
					: Response.json({ runs: [] }),
		};
		globalThis.fetch = (async (url: string, init?: RequestInit) =>
			(routes[String(url)] ?? (() => Response.json(listed)))(
				init,
			)) as unknown as typeof fetch;
		const back = history.back;
		let backs = 0;
		history.back = () => {
			backs++;
		};
		const opened: string[] = [];
		try {
			const view = render(
				<ShipsPage
					onRun={(id) => {
						opened.push(id);
						// As WebKit does inside location.replace: the run's
						// address, still with the Review entry's state.
						history.replaceState(history.state, "", `#ships/${id}`);
						window.dispatchEvent(new PopStateEvent("popstate"));
					}}
				/>,
			);
			fireEvent.click(
				await view.findByRole("checkbox", { name: "net-staging" }),
			);
			fireEvent.click(view.getByRole("button", { name: "Next" }));
			fireEvent.click(await view.findByRole("button", { name: "Approve" }));
			await waitFor(() => expect(opened).toEqual(["run-1"]));
			expect(backs).toBe(0);
		} finally {
			history.back = back;
			history.replaceState(null, "", "#");
		}
	});

	test("a plan the server refuses shows why and stays on the pick", async () => {
		globalThis.fetch = (async (url: string) =>
			String(url).includes("/api/ship/plan")
				? Response.json(
						{ error: "the targets depend on each other" },
						{ status: 400 },
					)
				: Response.json({
						targets: [plan("net-staging")],
						errors: [],
					})) as unknown as typeof fetch;
		const view = render(<ShipsPage />);
		fireEvent.click(await view.findByRole("checkbox", { name: "net-staging" }));
		fireEvent.click(view.getByRole("button", { name: "Next" }));
		expect(
			await view.findByText("the targets depend on each other"),
		).toBeTruthy();
		expect(view.getByRole("checkbox", { name: "net-staging" })).toBeTruthy();
	});

	/** Serves the pick, its plan, and `start` for the start route, recording what that was sent. */
	/** Every body the start route was sent, as `serveStart` records them. */
	let startBodies: unknown[] = [];
	const serveStart = (start: Response) => {
		const started: unknown[] = [];
		startBodies = [];
		const routes: Record<string, (init?: RequestInit) => Response> = {
			"/api/ship/plan": () => Response.json(composed([["net-staging"]])),
			"/api/ship/runs?limit=1": () => Response.json({ runs: [] }),
			"/api/ship/runs": (init) => {
				if (init?.method !== "POST") {
					return Response.json({ runs: [] });
				}
				startBodies.push(JSON.parse(String(init?.body)));
				started.push(JSON.parse(String(init?.body)).picks);
				return start;
			},
		};
		globalThis.fetch = (async (url: string, init?: RequestInit) =>
			(routes[String(url)] ?? (() => Response.json(listed)))(
				init,
			)) as unknown as typeof fetch;
		return started;
	};
	test("a versioned target picks a bump or an exact version, and Approve ships the reviewed version", async () => {
		const versioned = (name: string, version?: string) => ({
			command: "bin/s2s ship",
			plan: {
				name,
				versioned: true,
				...(version && { version }),
				dependencies: [],
				steps: [],
			},
		});
		const planned: unknown[] = [];
		const started: unknown[] = [];
		const bodyOf = (init?: RequestInit) => JSON.parse(String(init?.body)).picks;
		const start = (init: RequestInit) => {
			started.push(bodyOf(init));
			return Response.json(
				{ id: "run-1", started: 1, status: "running", notes: [], targets: [] },
				{ status: 201 },
			);
		};
		const routes: Record<string, (init?: RequestInit) => Response> = {
			"/api/ship/plan": (init) => {
				planned.push(bodyOf(init));
				return Response.json({
					waves: [["staging", "prod"]],
					targets: [
						{
							name: "staging",
							command: "bin/s2s ship",
							bump: "minor",
							version: "0.2.0",
							dependencies: [],
							steps: [],
							waves: [],
						},
						{
							name: "prod",
							command: "bin/s2s ship",
							version: "0.1.4",
							dependencies: [],
							steps: [],
							waves: [],
						},
					],
					offered: [],
					errors: [],
				});
			},
			"/api/ship/runs?status=running": () => Response.json({ runs: [] }),
			"/api/ship/runs?limit=1": () => Response.json({ runs: [] }),
			"/api/ship/runs": (init) =>
				init?.method === "POST" ? start(init) : Response.json({ runs: [] }),
		};
		const listing = {
			targets: [versioned("staging", "0.1.4"), versioned("prod")],
			errors: [],
		};
		globalThis.fetch = (async (url: string, init?: RequestInit) =>
			(routes[String(url)] ?? (() => Response.json(listing)))(
				init,
			)) as unknown as typeof fetch;
		try {
			const view = render(<ShipsPage onRun={() => {}} />);
			fireEvent.click(await view.findByRole("checkbox", { name: "staging" }));
			fireEvent.click(view.getByRole("checkbox", { name: "prod" }));

			const bump = (await view.findByRole("combobox", {
				name: "staging's bump",
			})) as HTMLSelectElement;
			expect(bump.value).toBe("default");
			fireEvent.change(bump, { target: { value: "minor" } });
			// prod resolves no version by itself, so it waits on one typed in.
			const version = view.getByRole("textbox", { name: "prod's version" });
			const next = view.getByRole("button", { name: "Next" });
			expect(next.hasAttribute("disabled")).toBe(true);
			fireEvent.change(version, { target: { value: "0.1.4" } });
			await waitFor(() => expect(next.hasAttribute("disabled")).toBe(false));

			fireEvent.click(next);
			expect(await view.findByText(/0\.2\.0 \(minor\)/)).toBeTruthy();
			expect(planned).toEqual([
				[
					{ name: "staging", bump: "minor" },
					{ name: "prod", version: "0.1.4" },
				],
			]);
			fireEvent.click(view.getByRole("button", { name: "Approve" }));
			await waitFor(() =>
				expect(started).toEqual([
					[
						{ name: "staging", version: "0.2.0" },
						{ name: "prod", version: "0.1.4" },
					],
				]),
			);
		} finally {
			history.replaceState(null, "", "#");
		}
	});

	const listed = { targets: [plan("net-staging")], errors: [] };

	const reviewed = async (onRun: (id: string) => void = () => {}) => {
		const view = render(<ShipsPage onRun={onRun} />);
		fireEvent.click(await view.findByRole("checkbox", { name: "net-staging" }));
		fireEvent.click(view.getByRole("button", { name: "Next" }));
		fireEvent.click(await view.findByRole("button", { name: "Approve" }));
		return view;
	};

	test("Ship on Review starts the reviewed picks and opens the run", async () => {
		const started = serveStart(Response.json({ id: "run-1" }, { status: 201 }));
		const opened: string[] = [];
		await reviewed((id) => opened.push(id));
		await waitFor(() => expect(opened).toEqual(["run-1"]));
		expect(started).toEqual([[{ name: "net-staging" }]]);
	});

	test("Review starts the ship supervised with 5 fixes, the count set by − and +, or unsupervised when switched off", async () => {
		serveStart(Response.json({ id: "run-1" }, { status: 201 }));
		const bodies = startBodies;
		const view = render(<ShipsPage />);
		const review = async () => {
			fireEvent.click(
				await view.findByRole("checkbox", { name: "net-staging" }),
			);
			fireEvent.click(view.getByRole("button", { name: "Next" }));
			return view.findByRole("region", { name: "Supervise" });
		};
		const card = await review();
		expect(
			within(card).getByRole("status", { name: "Fixes" }).textContent,
		).toBe("5");
		fireEvent.click(within(card).getByRole("button", { name: "More fixes" }));
		fireEvent.click(view.getByRole("button", { name: "Approve" }));
		await waitFor(() => expect(bodies).toHaveLength(1));
		expect(bodies[0]).toEqual({
			picks: [{ name: "net-staging" }],
			supervise: { budget: 6 },
			autoApprove: true,
		});

		fireEvent.click(
			within(await review()).getByRole("switch", { name: "Supervise" }),
		);
		fireEvent.click(view.getByRole("switch", { name: "Auto-approve" }));
		fireEvent.click(view.getByRole("button", { name: "Approve" }));
		await waitFor(() => expect(bodies).toHaveLength(2));
		expect(bodies[1]).toEqual({
			picks: [{ name: "net-staging" }],
			autoApprove: false,
		});
	});

	test("a refused start shows its reason under the steps and Ship stays", async () => {
		serveStart(Response.json({ error: "a ship is running" }, { status: 409 }));
		const view = await reviewed();
		expect(await view.findByText("a ship is running")).toBeTruthy();
		expect(view.getByRole("button", { name: "Approve" })).toBeTruthy();
	});

	test("past runs are listed on the History page, the pick heading a History button to it while its cards hold their place", async () => {
		let releaseTargets = () => {};
		const targetsReady = new Promise<void>((resolve) => {
			releaseTargets = resolve;
		});
		globalThis.fetch = (async (url: string) => {
			const path = String(url);
			if (path === "/api/ship/runs") {
				return Response.json({
					runs: [
						{
							id: "run-2",
							started: Date.UTC(2026, 10, 15, 12),
							status: "failed",
							targets: [
								{ name: "net-staging", steps: [] },
								{ name: "s2s-staging", steps: [] },
							],
						},
					],
				});
			}
			if (path.startsWith("/api/ship/targets")) {
				await targetsReady;
			}
			return Response.json(listed);
		}) as unknown as typeof fetch;
		const slot = document.createElement("header");
		document.body.append(slot);
		const pick = render(
			<TopBarFrame value={{ slot, area: { page: "ships" } }}>
				<ShipsPage />
			</TopBarFrame>,
		);
		expect(
			await pick.findByRole("region", { name: "reading the targets" }),
		).toBeTruthy();
		expect(pick.getByRole("heading", { name: "Ships" })).toBeTruthy();
		releaseTargets();
		await pick.findByRole("checkbox", { name: "net-staging" });
		expect(
			pick.queryByRole("region", { name: "reading the targets" }),
		).toBeNull();
		fireEvent.click(pick.getByRole("button", { name: "History" }));
		expect(location.hash).toBe("#ships/history");
		pick.unmount();
		slot.remove();
		location.hash = "#ships/history";
		const view = render(<ShipsPage />);
		const runs = await view.findByRole("region", { name: "Runs" });
		const link = await within(runs).findByRole("link");
		expect(link.getAttribute("href")).toBe("#ships/run-2");
		expect(link.textContent).toContain("net-staging, s2s-staging");
		expect(link.textContent).toContain("Failed");
		location.hash = "";
	});

	test("a ship under way shows on top and holds Next, for one runs at a time", async () => {
		const asked: string[] = [];
		globalThis.fetch = (async (url: string) => {
			asked.push(String(url));
			return String(url) === "/api/ship/runs?status=running"
				? Response.json({
						runs: [
							{
								id: "run-3",
								started: Date.UTC(2026, 10, 16, 12),
								status: "running",
								notes: [],
								targets: [{ name: "net-staging", steps: [] }],
							},
						],
					})
				: Response.json(listed);
		}) as unknown as typeof fetch;
		const opened: string[] = [];
		const view = render(<ShipsPage onRun={(id) => opened.push(id)} />);
		await waitFor(() => expect(opened).toEqual(["run-3"]));
		const now = await view.findByRole("region", { name: "Shipping now" });
		expect(within(now).getByRole("link").getAttribute("href")).toBe(
			"#ships/run-3",
		);
		fireEvent.click(view.getByRole("checkbox", { name: "net-staging" }));
		expect(
			view.getByRole("button", { name: "Next" }).hasAttribute("disabled"),
		).toBe(true);
		expect(view.getByText(/One ship runs at a time/)).toBeTruthy();
		expect(asked).not.toContain("/api/ship/runs?limit=1");
	});

	test("a ship that ended while the stream was down stops holding Next once it is back", async () => {
		const run = {
			id: "run-3",
			started: Date.UTC(2026, 10, 16, 12),
			status: "running",
			notes: [],
			targets: [{ name: "net-staging", steps: [] }],
		};
		let runs = [run];
		globalThis.fetch = (async (url: string) =>
			String(url) === "/api/ship/runs?status=running"
				? Response.json({ runs })
				: String(url) === "/api/ship/runs?limit=1"
					? Response.json({ runs: [{ ...run, status: "done" }] })
					: Response.json(listed)) as unknown as typeof fetch;
		const view = render(<ShipsPage onRun={() => {}} />);
		await view.findByRole("region", { name: "Shipping now" });
		fireEvent.click(view.getByRole("checkbox", { name: "net-staging" }));
		expect(view.getByText(/One ship runs at a time/)).toBeTruthy();
		// The run's last push went unsaid while the stream was down.
		runs = [];
		SHIP_BUS.dispatch("open", true);
		await waitFor(() =>
			expect(view.queryByRole("region", { name: "Shipping now" })).toBeNull(),
		);
		expect(view.queryByText(/One ship runs at a time/)).toBeNull();
		expect(
			view.getByRole("button", { name: "Next" }).hasAttribute("disabled"),
		).toBe(false);
	});

	const serveNewest = (status: string, recapSeen?: number) => {
		globalThis.fetch = (async (url: string) => {
			const run = {
				id: "run-9",
				started: Date.UTC(2026, 10, 16, 12),
				status,
				...(recapSeen !== undefined && { recapSeen }),
				notes: [],
				targets: [{ name: "net-staging", steps: [] }],
			};
			if (String(url) === "/api/ship/runs?status=running") {
				return Response.json({ runs: [] });
			}
			return String(url) === "/api/ship/runs?limit=1"
				? Response.json({ runs: [run] })
				: Response.json(listed);
		}) as unknown as typeof fetch;
	};

	test("opens the recap of a finished ship not yet seen, when none is running", async () => {
		serveNewest("done");
		const opened: string[] = [];
		render(<ShipsPage onRun={(id) => opened.push(id)} />);
		await waitFor(() => expect(opened).toEqual(["run-9"]));
	});

	test("stays on the index once the recap is seen or the newest ship was stopped", async () => {
		serveNewest("done", 1_000);
		const opened: string[] = [];
		const view = render(<ShipsPage onRun={(id) => opened.push(id)} />);
		await view.findByRole("button", { name: "Next" });
		expect(opened).toEqual([]);
		cleanup();
		serveNewest("stopped");
		const again = render(<ShipsPage onRun={(id) => opened.push(id)} />);
		await again.findByRole("button", { name: "Next" });
		expect(opened).toEqual([]);
	});

	test("a failed newest ship stays active: opened, listed with its bar, and Next still works", async () => {
		serveNewest("failed");
		const opened: string[] = [];
		const view = render(<ShipsPage onRun={(id) => opened.push(id)} />);
		await waitFor(() => expect(opened).toEqual(["run-9"]));
		const now = await view.findByRole("region", { name: "Shipping now" });
		expect(within(now).getByRole("progressbar")).toBeTruthy();
		expect(within(now).getByText(/Failed/)).toBeTruthy();
		fireEvent.click(view.getByRole("checkbox", { name: "net-staging" }));
		expect(
			view.getByRole("button", { name: "Next" }).hasAttribute("disabled"),
		).toBe(false);
	});

	test("Approve still starts the ship and opens it while a failed ship is the newest", async () => {
		const failed = {
			id: "run-9",
			started: 1,
			status: "failed",
			notes: [],
			targets: [{ name: "net-staging", steps: [] }],
		};
		const started: unknown[] = [];
		const routes: Record<string, (init?: RequestInit) => Response> = {
			"/api/ship/plan": () => Response.json(composed([["net-staging"]])),
			"/api/ship/runs?status=running": () => Response.json({ runs: [] }),
			"/api/ship/runs?limit=1": () => Response.json({ runs: [failed] }),
			"/api/ship/runs": (init) => {
				started.push(init?.method ?? "GET");
				return init?.method === "POST"
					? Response.json(
							{ ...failed, id: "run-10", status: "running" },
							{ status: 201 },
						)
					: Response.json({ runs: [failed] });
			},
		};
		globalThis.fetch = (async (url: string, init?: RequestInit) =>
			(routes[String(url)] ?? (() => Response.json(listed)))(
				init,
			)) as unknown as typeof fetch;
		const opened: string[] = [];
		const view = render(<ShipsPage onRun={(id) => opened.push(id)} />);
		await waitFor(() => expect(opened).toEqual(["run-9"]));
		fireEvent.click(await view.findByRole("checkbox", { name: "net-staging" }));
		fireEvent.click(view.getByRole("button", { name: "Next" }));
		fireEvent.click(await view.findByRole("button", { name: "Approve" }));
		await waitFor(() => expect(opened).toEqual(["run-9", "run-10"]));
		expect(started).toContain("POST");
	});

	test("opens straight into the active ship without flashing the picker or checking targets, and the Ships breadcrumb returns to the picker", async () => {
		const failedRun = {
			id: "run-active",
			started: Date.UTC(2026, 10, 16, 12),
			status: "failed",
			notes: [],
			targets: [
				{
					name: "net-staging",
					command: "bin/net ship",
					dependencies: [],
					steps: [
						{
							id: "deploy",
							does: "Deploy",
							dependencies: [],
							status: "failed",
							output: [],
							prompts: [],
							error: "boom",
						},
					],
				},
			],
		};
		const asked: string[] = [];
		globalThis.fetch = (async (url: string) => {
			const path = String(url);
			asked.push(path);
			if (path === "/api/ship/waiting") {
				return Response.json([]);
			}
			if (path === "/api/ship/runs" || path === "/api/ship/runs?limit=1") {
				return Response.json({ runs: [failedRun] });
			}
			if (path === "/api/ship/runs?status=running") {
				return Response.json({ runs: [] });
			}
			if (path === "/api/ship/runs/run-active") {
				return Response.json(failedRun);
			}
			return Response.json(listed);
		}) as unknown as typeof fetch;

		function NavPoll() {
			return <div>{useShipFailed() ? "failed-badge" : "idle"}</div>;
		}
		const nav = render(<NavPoll />);
		await nav.findByText("failed-badge");
		asked.length = 0;

		const slot = document.createElement("header");
		document.body.append(slot);
		const opened: string[] = [];
		let closed = 0;
		const view = render(
			<TopBarFrame value={{ slot, area: { page: "ships" } }}>
				<ShipsPage
					onRun={(id) => opened.push(id)}
					onClose={() => {
						closed++;
					}}
				/>
			</TopBarFrame>,
		);
		try {
			// Lands straight on the active run on frame 0 with no target picker flash.
			expect(
				view.queryByRole("region", { name: "reading the targets" }),
			).toBeNull();
			expect(view.queryByRole("button", { name: "Next" })).toBeNull();
			expect(await view.findByText("Stopped on a failure")).toBeTruthy();
			expect(opened).toEqual(["run-active"]);
			expect(asked.some((path) => path.startsWith("/api/ship/targets"))).toBe(
				false,
			);
			expect(asked).not.toContain("/api/ship/current");
			expect(asked).not.toContain("/api/ship/unshipped");
			expect(asked).not.toContain("/api/ship/versions");
			expect(asked).not.toContain("/api/ship/suggestions");
			// No duplicate /api/ship/runs fetches from StepRail estimates either.
			expect(asked.filter((path) => path === "/api/ship/runs")).toEqual([]);

			// Clicking the Ships breadcrumb opens the target picker with "Shipping now".
			fireEvent.click(within(slot).getByRole("button", { name: "Ships" }));
			expect(closed).toBe(1);
			expect(
				await view.findByRole("checkbox", { name: "net-staging" }),
			).toBeTruthy();
			const now = await view.findByRole("region", { name: "Shipping now" });
			expect(within(now).getByRole("link").getAttribute("href")).toBe(
				"#ships/run-active",
			);
		} finally {
			view.unmount();
			nav.unmount();
			slot.remove();
		}
	});

	test("stays on the current page when leaving Ships while a newly started ship is initializing", async () => {
		let finishStart: (response: Response) => void = () => {};
		const startPending = new Promise<Response>((resolve) => {
			finishStart = resolve;
		});
		let startCalled = false;
		globalThis.fetch = (async (url: string, init?: RequestInit) => {
			const path = String(url);
			if (path === "/api/ship/plan") {
				return Response.json({
					targets: [
						{
							name: "net-staging",
							command: "bin/net ship",
							dependencies: [],
							steps: [],
						},
					],
					waves: [["net-staging"]],
					offered: [],
					errors: [],
				});
			}
			if (path === "/api/ship/runs" && init?.method === "POST") {
				startCalled = true;
				return startPending;
			}
			if (path.startsWith("/api/ship/runs")) {
				return Response.json({ runs: [] });
			}
			return Response.json(listed);
		}) as unknown as typeof fetch;

		const opened: string[] = [];
		const view = render(<ShipsPage onRun={(id) => opened.push(id)} />);
		fireEvent.click(await view.findByRole("checkbox", { name: "net-staging" }));
		fireEvent.click(view.getByRole("button", { name: "Next" }));
		fireEvent.click(await view.findByRole("button", { name: "Approve" }));
		await waitFor(() => expect(startCalled).toBe(true));

		// User switches to a conversation while ship creation is still in flight.
		history.replaceState(null, "", "#conversations/conv-1");
		view.unmount();

		finishStart(
			Response.json(
				{
					id: "run-new",
					started: Date.UTC(2026, 10, 16, 12),
					status: "running",
					targets: [],
				},
				{ status: 201 },
			),
		);
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(opened).toEqual([]);
		expect(location.hash).toBe("#conversations/conv-1");
	});

	test("stays on the navigated hash when leaving #ships before unmount while a ship starts", async () => {
		let finishStart: (response: Response) => void = () => {};
		const startPending = new Promise<Response>((resolve) => {
			finishStart = resolve;
		});
		let startCalled = false;
		globalThis.fetch = (async (url: string, init?: RequestInit) => {
			const path = String(url);
			if (path === "/api/ship/plan") {
				return Response.json({
					targets: [
						{
							name: "net-staging",
							command: "bin/net ship",
							dependencies: [],
							steps: [],
						},
					],
					waves: [["net-staging"]],
					offered: [],
					errors: [],
				});
			}
			if (path === "/api/ship/runs" && init?.method === "POST") {
				startCalled = true;
				return startPending;
			}
			if (path.startsWith("/api/ship/runs")) {
				return Response.json({ runs: [] });
			}
			return Response.json(listed);
		}) as unknown as typeof fetch;

		const opened: string[] = [];
		const view = render(<ShipsPage onRun={(id) => opened.push(id)} />);
		fireEvent.click(await view.findByRole("checkbox", { name: "net-staging" }));
		fireEvent.click(view.getByRole("button", { name: "Next" }));
		fireEvent.click(await view.findByRole("button", { name: "Approve" }));
		await waitFor(() => expect(startCalled).toBe(true));

		// Hash moved away even before unmount (e.g. to History or another page).
		history.replaceState(null, "", "#ships/history");

		finishStart(
			Response.json(
				{
					id: "run-new",
					started: Date.UTC(2026, 10, 16, 12),
					status: "running",
					targets: [],
				},
				{ status: 201 },
			),
		);
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(opened).toEqual([]);
		expect(location.hash).toBe("#ships/history");
	});

	test("stays on the current page when leaving Ships while the initial active-run check is in flight", async () => {
		let finishRuns: (response: Response) => void = () => {};
		const runsPending = new Promise<Response>((resolve) => {
			finishRuns = resolve;
		});
		let checked = false;
		globalThis.fetch = (async (url: string) => {
			if (String(url) === "/api/ship/runs?status=running") {
				checked = true;
				return runsPending;
			}
			return Response.json(listed);
		}) as unknown as typeof fetch;

		const opened: string[] = [];
		const view = render(<ShipsPage onRun={(id) => opened.push(id)} />);
		await waitFor(() => expect(checked).toBe(true));

		history.replaceState(null, "", "#conversations/conv-2");
		view.unmount();

		finishRuns(
			Response.json({
				runs: [
					{
						id: "run-live",
						started: Date.UTC(2026, 10, 16, 12),
						status: "running",
						targets: [],
					},
				],
			}),
		);
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(opened).toEqual([]);
		expect(location.hash).toBe("#conversations/conv-2");
	});

	test("uses suggested bumps on Pick and Needed first, and supports changelog disclosure, Override, and Reset on Review", async () => {
		const planRequests: unknown[] = [];
		const suggestions = {
			"@stringsync/vexml": {
				bump: "minor",
				reason: "1 added, 1 fixed",
				entries: [
					{
						file: "feat.md",
						bump: "minor",
						category: "added",
						summary: "Retroactive visual changelog",
						body: "Retroactive visual changelog",
					},
					{
						file: "fix.md",
						bump: "patch",
						category: "fixed",
						summary: "Slur endpoints across system breaks",
						body: "Slur endpoints across system breaks",
					},
				],
			},
			"@stringsync/mdom": {
				bump: "minor",
				reason: "1 added",
				entries: [
					{
						file: "mdom-feat.md",
						bump: "minor",
						category: "added",
						summary: "Support new attribute",
						body: "Support new attribute",
					},
				],
			},
		};
		const targetsWithDeps = {
			targets: [
				{
					command: "bin/mdom ship",
					plan: {
						name: "@stringsync/mdom",
						bump: "patch",
						dependencies: [],
						steps: [{ id: "publish", does: "Publish mdom" }],
					},
				},
				{
					command: "bin/vexml ship",
					plan: {
						name: "@stringsync/vexml",
						bump: "patch",
						dependencies: ["@stringsync/mdom"],
						steps: [{ id: "publish", does: "Publish vexml" }],
					},
				},
			],
			errors: [],
		};
		const nextFor = (name: string, bump: string | undefined) => {
			const [major, minor, patch] =
				name === "@stringsync/vexml"
					? ([2, 0, 5] as const)
					: ([1, 4, 2] as const);
			if (bump === "major") {
				return `${major + 1}.0.0`;
			}
			if (bump === "minor") {
				return `${major}.${minor + 1}.0`;
			}
			return `${major}.${minor}.${patch + 1}`;
		};
		globalThis.fetch = (async (url: string, init?: RequestInit) => {
			const path = String(url);
			if (path.startsWith("/api/ship/targets")) {
				return Response.json(targetsWithDeps);
			}
			if (path === "/api/ship/current") {
				return Response.json({
					"@stringsync/vexml": "2.0.5",
					"@stringsync/mdom": "1.4.2",
				});
			}
			if (path === "/api/ship/suggestions") {
				return Response.json(suggestions);
			}
			if (path === "/api/ship/unshipped") {
				return Response.json({
					"@stringsync/vexml": 3,
					"@stringsync/mdom": 2,
				});
			}
			if (path === "/api/ship/versions") {
				return Response.json({});
			}
			if (path === "/api/ship/plan") {
				const body = JSON.parse(String(init?.body)) as {
					picks: { name: string; bump?: string }[];
				};
				planRequests.push(body.picks);
				const hasMdom = body.picks.some(
					(each) => each.name === "@stringsync/mdom",
				);
				return Response.json({
					waves: hasMdom
						? [["@stringsync/mdom"], ["@stringsync/vexml"]]
						: [["@stringsync/vexml"]],
					targets: body.picks.map((pick) => ({
						name: pick.name,
						bump: pick.bump,
						version: nextFor(pick.name, pick.bump),
						dependencies:
							pick.name === "@stringsync/vexml" ? ["@stringsync/mdom"] : [],
						steps: [],
					})),
					offered: hasMdom
						? []
						: [{ name: "@stringsync/mdom", for: ["@stringsync/vexml"] }],
				});
			}
			return Response.json({ runs: [] });
		}) as unknown as typeof fetch;

		const view = render(<ShipsPage />);
		const vexmlBox = await view.findByRole("checkbox", {
			name: "@stringsync/vexml",
		});
		// Wait for current + suggestions to land on the Pick card.
		await view.findByText(/2\.0\.5 → 2\.1\.0/);
		// Pick vexml: calm Pick card shows Suggested pill and NO bump dropdown.
		fireEvent.click(vexmlBox);
		expect(view.queryByLabelText("@stringsync/vexml's bump")).toBeNull();
		expect(view.getByText("• Suggested")).toBeTruthy();

		// Next -> Needed first pulls in mdom pre-selected at its suggested minor bump.
		fireEvent.click(view.getByRole("button", { name: "Next" }));
		await view.findByText("Ship these first?");
		expect(planRequests[0]).toEqual([
			{ name: "@stringsync/vexml", bump: "minor" },
		]);
		expect(view.getByText(/1\.4\.2 → 1\.5\.0/)).toBeTruthy();

		// Next -> Review with both targets at their suggested minor bumps.
		fireEvent.click(view.getByRole("button", { name: "Next" }));
		await view.findByText("Ready to ship 2 targets");
		expect(planRequests[1]).toEqual([
			{ name: "@stringsync/mdom", bump: "minor" },
			{ name: "@stringsync/vexml", bump: "minor" },
		]);

		// Changelog preview starts collapsed behind a shadcn Collapsible trigger.
		const trigger = view.getByRole("button", { name: /2 changelog entries/ });
		expect(view.queryByText("Retroactive visual changelog")).toBeNull();
		fireEvent.click(trigger);
		expect(await view.findByText("Retroactive visual changelog")).toBeTruthy();
		expect(view.getByText("Slur endpoints across system breaks")).toBeTruthy();

		// Quiet Override button reveals patch / minor / major and re-plans on major.
		const vexmlCard = view.getByRole("article", { name: "@stringsync/vexml" });
		const overrideButton = Array.from(
			vexmlCard.querySelectorAll("button"),
		).find((each) => each.textContent?.trim() === "Override");
		expect(overrideButton).toBeTruthy();
		fireEvent.click(overrideButton as HTMLButtonElement);
		const majorButton = Array.from(vexmlCard.querySelectorAll("button")).find(
			(each) => each.textContent?.includes("3.0.0 major"),
		);
		expect(majorButton).toBeTruthy();
		fireEvent.click(majorButton as HTMLButtonElement);

		await waitFor(() =>
			expect(planRequests[2]).toEqual([
				{ name: "@stringsync/mdom", bump: "minor" },
				{ name: "@stringsync/vexml", bump: "major" },
			]),
		);
		expect(vexmlCard.textContent).toContain("Overridden");
		expect(vexmlCard.textContent).toContain("2.0.5");
		expect(vexmlCard.textContent).toContain("3.0.0");

		// Reset restores the suggested minor bump and re-plans.
		const resetButton = Array.from(vexmlCard.querySelectorAll("button")).find(
			(each) => each.textContent?.includes("Reset to 2.1.0"),
		);
		expect(resetButton).toBeTruthy();
		fireEvent.click(resetButton as HTMLButtonElement);
		await waitFor(() =>
			expect(planRequests[3]).toEqual([
				{ name: "@stringsync/mdom", bump: "minor" },
				{ name: "@stringsync/vexml", bump: "minor" },
			]),
		);
		expect(vexmlCard.textContent).toContain("• Suggested");
	});

	test("refreshes unshipped counts and suggestions when returning from a ship run", async () => {
		let phase: "before" | "after" = "before";
		globalThis.fetch = (async (url: string) => {
			const path = String(url);
			if (
				path === "/api/ship/runs?running=1" ||
				path === "/api/ship/runs?limit=1"
			) {
				return Response.json([]);
			}
			if (path === "/api/ship/runs/run-1") {
				return Response.json({
					id: "run-1",
					started: Date.UTC(2026, 11, 5, 23, 52),
					status: "done",
					notes: [],
					targets: [],
				});
			}
			if (path.startsWith("/api/ship/targets")) {
				return Response.json({
					targets: [
						plan("sound2score-staging", "patch"),
						plan("sound2score-prod"),
					],
					errors: [],
				});
			}
			if (path === "/api/ship/unshipped") {
				return Response.json(
					phase === "before"
						? { "sound2score-staging": 6, "sound2score-prod": 6 }
						: { "sound2score-staging": 0, "sound2score-prod": 0 },
				);
			}
			if (path === "/api/ship/suggestions") {
				return Response.json(
					phase === "before"
						? {
								"sound2score-staging": {
									bump: "patch",
									reason: "2 fixed",
									entries: [],
									notes: "",
								},
							}
						: {},
				);
			}
			return Response.json({});
		}) as unknown as typeof fetch;

		const view = render(<ShipsPage run={null} />);
		expect(await view.findByText(/6 commits since last ship/)).toBeTruthy();
		expect(await view.findByText(/Suggested patch · 2 fixed/)).toBeTruthy();

		view.rerender(<ShipsPage run="run-1" />);
		await waitFor(() =>
			expect(
				view.queryByRole("checkbox", { name: "sound2score-staging" }),
			).toBeNull(),
		);

		phase = "after";
		view.rerender(<ShipsPage run={null} />);
		await waitFor(() => expect(view.getAllByText(/up to date/).length).toBe(2));
		expect(view.queryByText(/6 commits since last ship/)).toBeNull();
		expect(view.queryByText(/Suggested patch · 2 fixed/)).toBeNull();
	});
});
