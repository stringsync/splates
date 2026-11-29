import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { OpenPortProvider } from "core/system";
import { Duration } from "core/time";
import { FakeTimer } from "core/time/testing";
import { FORMAT } from "../records";
import { add, WorktreeService } from "../tasks";
import { Testing } from "../testing";
import { RUNNING } from "./release";
import { dev, devPorts } from "./server";
import { eventually, post, readUntil, serving, taskForm } from "./testing";

describe("dev", () => {
	let deps: Testing;

	beforeEach(async () => {
		deps = await Testing.open();
	});

	afterEach(() => deps.disposeAsync());

	it("refuses every request once a newer splates has moved the records on", async () => {
		await serving(deps, async (snapshot, port) => {
			expect((await snapshot()).tasks).toEqual([]);
			await deps.storage.document("format").write(FORMAT + 1);

			const response = await fetch(`http://127.0.0.1:${port}/api/snapshot`);

			expect(response.status).toBe(409);
			expect(await response.text()).toContain(
				"bunx @stringsync/splates@latest",
			);
		});
	});

	it("refuses a project whose migration failed with why, and opens it once a retry passes", async () => {
		// Opened as `splates server` opens it, so its records migrate first.
		const unopened = Object.create(deps, {
			opened: { value: [] },
		}) as Testing;
		await deps.fs.write(
			`${deps.splatesDir}-migration.json`,
			JSON.stringify({
				from: 1,
				to: FORMAT,
				step: "splits lanes",
				error: "lanes are tangled",
				release: RUNNING,
				fallback: "0.0.47",
				at: "2026-10-20T00:00:00.000Z",
			}),
		);
		await deps.fs.mkdir(deps.splatesDir, { recursive: true });
		await deps.fs.write(`${deps.splatesDir}/format`, "1\n");

		await serving(unopened, async (_, port) => {
			const refused = await fetch(`http://127.0.0.1:${port}/api/snapshot`);
			expect(refused.status).toBe(409);
			expect(await refused.json()).toMatchObject({
				reason: "migration_failed",
			});

			const said = (await (
				await fetch(`http://127.0.0.1:${port}/api/migration`)
			).json()) as { failure: { error: string }; fix: string };
			expect(said.failure.error).toBe("lanes are tangled");
			expect(said.fix).toStartWith("claude '");
			expect(said.fix).toContain("lanes are tangled");

			// As though an agent fixed the records and migrated them itself.
			await deps.fs.write(`${deps.splatesDir}/format`, `${FORMAT}\n`);
			const retried = await post(port, "/api/migration/retry", "");
			expect(retried.status).toBe(200);
			const opened = await fetch(`http://127.0.0.1:${port}/api/snapshot`);
			expect(opened.status).toBe(200);
			expect(await deps.fs.exists(`${deps.splatesDir}-migration.json`)).toBe(
				false,
			);
		});
	});

	it("says where it listens on this machine while it serves, for `splates update` to find", async () => {
		const server = await dev(deps, { ports: OpenPortProvider.any() });
		const said = JSON.parse(
			await deps.fs.read(`${deps.splatesHome}/server.json`),
		) as { url: string; release: string };

		expect(said.url).toBe(`http://127.0.0.1:${server.port}`);
		expect(said.release).toBe(RUNNING);
		await server.disposeAsync();
		expect(await deps.fs.exists(`${deps.splatesHome}/server.json`)).toBe(false);
	});

	it("reads the repo only while a page listens", async () => {
		const reads = new CountingService(deps);
		const home = Object.assign(
			Object.create(Object.getPrototypeOf(deps)),
			deps,
			{
				service: reads,
			},
		) as Testing;

		await serving(home, async (_, port) => {
			// Long past the settle a change waits out before the read it starts.
			const opened = reads.count;
			await Bun.sleep(250);
			expect(reads.count).toBe(opened);

			const next = reads.nextRead();
			const events = await fetch(`http://127.0.0.1:${port}/events`);
			const reader = events.body?.getReader();
			await next;
			await reader?.cancel();
		});
	}, 15_000);

	it("moves up to an open port when the one it asks for is taken", async () => {
		const held = await dev(deps, { ports: OpenPortProvider.any() });

		try {
			const server = await dev(deps, { ports: devPorts(held.port) });

			try {
				expect(server.port).toBeGreaterThan(held.port);
			} finally {
				await server.disposeAsync();
			}
		} finally {
			await held.disposeAsync();
		}
	});

	it("serves each task's fields and its SPLATES.md as data", async () => {
		await deps.journal.record("add", "alpha", () => add(deps, "alpha"), {
			base: "main",
			tasks: [],
			goal: "land it",
			subjects: [],
			agent: null,
			model: null,
		});
		const alpha = (await deps.service.find("alpha")).path;
		await deps.fs.write(
			`${alpha}/SPLATES.md`,
			"# alpha\n\n## Goal\nland it\n\n## Next\n- [ ] the rest\n",
		);

		await serving(deps, async (snapshot) => {
			const { tasks } = await snapshot();

			expect(tasks).toHaveLength(1);
			expect(tasks[0]?.task).toBe("alpha");
			expect(tasks[0]?.branch).toBe("task/alpha");
			expect(tasks[0]?.status).toBe("working");
			expect(tasks[0]?.plan).toContain("- [ ] the rest");
		});
	});

	it("samples every live task each second and serves the governor's bottleneck reads", async () => {
		await add(deps, "alpha");
		const timer = new FakeTimer();

		await serving(
			deps,
			async (snapshot, port) => {
				await snapshot();
				expect(timer.intervals.map((each) => each.delay)).toEqual([
					Duration.secs(1),
				]);
				timer.fireIntervals();

				let now: {
					at: string | null;
					tasks: { task: string; attribution: string }[];
					tag: { mode: string };
				} = { at: null, tasks: [], tag: { mode: "" } };
				expect(
					await eventually(async () => {
						now = (await (
							await fetch(
								`http://127.0.0.1:${port}/api/governor/bottlenecks/now`,
							)
						).json()) as typeof now;
						return now.at !== null;
					}, 5_000),
				).toBe(true);
				expect(now.tasks.map(({ task }) => task)).toEqual(["alpha"]);
				expect(now.tag.mode).toBe("off");

				const card = await fetch(
					`http://127.0.0.1:${port}/api/governor/scorecard`,
				);
				expect(card.status).toBe(200);
				expect(
					((await card.json()) as { watchdogs: unknown[] }).watchdogs,
				).toHaveLength(6);
			},
			{ bottleneckTimer: timer },
		);
	});

	it("reports a task whose worktree is gone as orphaned", async () => {
		await add(deps, "alpha");
		await deps.fs.rm((await deps.service.find("alpha")).path, {
			recursive: true,
			force: true,
		});

		await serving(deps, async (snapshot) => {
			expect((await snapshot()).tasks[0]?.status).toBe("orphaned");
		});
	});

	it("serves the SPLATES.md verbatim, leaving the page to render it", async () => {
		await add(deps, "alpha");
		const alpha = (await deps.service.find("alpha")).path;
		await deps.fs.write(
			`${alpha}/SPLATES.md`,
			"# alpha\n\n## Next\n- [ ] drop <script>alert(1)</script>\n",
		);

		await serving(deps, async (snapshot) => {
			// The server is a data source now: escaping is React's job, and a
			// server that pre-escaped would double-escape once it got there.
			expect((await snapshot()).tasks[0]?.plan).toContain(
				"<script>alert(1)</script>",
			);
		});
	});

	it("serves the page the browser asks for its assets from", async () => {
		await add(deps, "alpha");

		await serving(deps, async (_snapshot, port) => {
			const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();

			expect(html).toContain("<title>splates</title>");
			expect(html).toContain(`<div id="root">`);
			expect(html).toMatch(/href="\/styles\.css\?v=\w+"/);
			expect(html).toMatch(/src="\/main\.js\?v=\w+"/);
		});
	});

	it("serves a manifest and icons the page can be installed as an app with", async () => {
		await add(deps, "alpha");

		await serving(deps, async (_snapshot, port) => {
			const at = `http://127.0.0.1:${port}`;
			const html = await (await fetch(`${at}/`)).text();
			// Without credentials, Cloudflare Access would turn the manifest away.
			expect(html).toContain(
				`<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials" />`,
			);

			// iOS asks for the home screen icon without cookies, so it is inline.
			expect(html).toMatch(
				/rel="apple-touch-icon" href="data:image\/png;base64,iVBOR/,
			);

			const response = await fetch(`${at}/manifest.webmanifest`);
			expect(response.headers.get("content-type")).toContain(
				"application/manifest+json",
			);
			const manifest = await response.json();
			expect(manifest.display).toBe("standalone");
			expect(manifest.start_url).toBe("/");
			// What each icon turns out to be: a PNG, by its signature, as wide as
			// the manifest says, by the width in its IHDR chunk.
			const served = await Promise.all(
				manifest.icons.map(async ({ src }: { src: string }) => {
					const icon = await fetch(`${at}${src}`);
					const bytes = new Uint8Array(await icon.arrayBuffer());
					const width = new DataView(bytes.buffer).getUint32(16);
					return {
						type: icon.headers.get("content-type"),
						png: new TextDecoder().decode(bytes.slice(1, 4)) === "PNG",
						sizes: `${width}x${width}`,
					};
				}),
			);
			expect(served).toEqual(
				manifest.icons.map(({ sizes }: { sizes: string }) => ({
					type: "image/png",
					png: true,
					sizes,
				})),
			);
		});
	});

	it("answers a path it does not serve with a 404", async () => {
		await add(deps, "alpha");

		await serving(deps, async (_snapshot, port) => {
			const response = await fetch(`http://127.0.0.1:${port}/nope`);

			expect(response.status).toBe(404);
		});
	});

	it("serves the React app already bundled, with nothing left to fetch", async () => {
		await add(deps, "alpha");

		await serving(deps, async (_snapshot, port) => {
			const response = await fetch(`http://127.0.0.1:${port}/main.js`);
			const entry = await response.text();
			// The entry starts the app, which it fetches as chunks beside the ones
			// a page loads when it is first opened.
			const names = [...new Set(entry.match(/chunk-\w+\.js/g))];
			expect(names.length).toBeGreaterThan(1);
			const chunks = await Promise.all(
				names.map(async (name) => {
					const chunk = await fetch(`http://127.0.0.1:${port}/${name}`);
					expect(chunk.headers.get("cache-control")).toContain("immutable");
					return chunk.text();
				}),
			);
			const js = [entry, ...chunks].join("\n");

			expect(response.headers.get("content-type")).toContain("text/javascript");
			// React is in the file rather than imported from anywhere, which is what
			// makes the page work with no network and no import map.
			expect(js).not.toContain('from "react"');
			// A name like `createRoot` can be minified away; the symbol React tags
			// its elements with is a string, and stays.
			expect(js).toContain("react.transitional.element");
			// The page's own markup reached the bundle, so this is the app and not
			// an empty entry module that failed to pull anything in.
			expect(js).toContain("splates");
		});
	});

	it("serves the stylesheet Tailwind compiled, not the import that asks for it", async () => {
		await add(deps, "alpha");

		await serving(deps, async (_snapshot, port) => {
			const css = await (
				await fetch(`http://127.0.0.1:${port}/styles.css`)
			).text();

			// Either at-rule surviving into the output means Tailwind did not run,
			// and the page would come out with no classes at all.
			expect(css).not.toContain('@import "tailwindcss"');
			expect(css).not.toContain("@tailwind utilities");
			expect(css).toContain("color-scheme: dark");
			// Real utilities, not just the theme block: Tailwind emits only the
			// classes it can see, and it compiles happily to nothing at all when it
			// is pointed at no sources. One class from the page and one from the
			// `Markdown` component beside it, since they are found by
			// separate `@source` lines.
			expect(css).toContain("max-w-xl");
			expect(css).toContain("list-disc");
		});
	});

	it("pushes over SSE when a task changes, and stays quiet when it does not", async () => {
		await add(deps, "alpha");

		await serving(deps, async (_snapshot, port) => {
			const events = await fetch(`http://127.0.0.1:${port}/events`);
			const reader = (events.body ?? new ReadableStream()).getReader();
			await add(deps, "beta");

			// The poll only pushes on a change, so this drains the connect comment
			// and then blocks until the new task lands. A server that pushed nothing
			// fails here by timing the test out.
			const sse = await readUntil(reader, "data: changed");

			expect(sse).toContain("data: changed");
			await reader.cancel();
		});
	}, 15_000);

	it("refuses a write from another site", async () => {
		await serving(deps, async (_snapshot, port) => {
			const response = await post(port, "/api/todos", taskForm("planted"), {
				origin: "https://evil.example",
			});

			expect(response.status).toBe(403);
			expect(await deps.tasks.all()).toEqual([]);
		});
	});

	it("refuses a host it was not told about, and serves one it was", async () => {
		const server = await dev(deps, {
			ports: OpenPortProvider.any(),
			hosts: ["repo.splates.example"],
		});
		try {
			const as = (host: string) =>
				fetch(`http://127.0.0.1:${server.port}/api/snapshot`, {
					headers: { host },
				});

			expect((await as("rebound.example")).status).toBe(403);
			expect((await as("repo.splates.example")).status).toBe(200);
			expect((await as(`localhost:${server.port}`)).status).toBe(200);
			const signedIn = await fetch(
				`http://127.0.0.1:${server.port}/api/identity`,
			);
			expect(await signedIn.json()).toEqual({ email: null });
		} finally {
			await server.disposeAsync();
		}
	});
});

/** The test repo's worktrees, counting each read and telling who waits for one. */
class CountingService extends WorktreeService {
	count = 0;
	private waiting: (() => void)[] = [];

	constructor(from: Testing) {
		super(from.git, from.config, from.splatesDir, {
			fs: from.fs,
			ps: from.ps,
		});
	}

	/** Settles at the next read. */
	nextRead(): Promise<void> {
		return new Promise((resolve) => this.waiting.push(resolve));
	}

	override async list(...args: Parameters<WorktreeService["list"]>) {
		this.count += 1;
		for (const resolve of this.waiting.splice(0)) {
			resolve();
		}
		return super.list(...args);
	}
}
