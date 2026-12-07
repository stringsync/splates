import "./testing-dom";
import { afterEach, describe, expect, it } from "bun:test";
import type { RunView } from "@splates/server/rigs/browser";
import { RigRunPage } from "./rig-run-page";
import { cleanup, fireEvent, render, waitFor } from "./testing";

afterEach(cleanup);

describe("RigRunPage", () => {
	it("shows public and local link rows with the slot emoji", () => {
		const view = render(
			<RigRunPage
				run={makeRun()}
				onRestart={async () => {}}
				onStop={() => {}}
				onAgain={() => {}}
				api={logApi}
			/>,
		);

		expect(view.queryByRole("link", { name: /^Open/ })).toBeNull();
		expect(view.container.textContent).toContain("😸");

		const local = view.getByRole("link", { name: /127\.0\.0\.1:54321/ });
		expect(local.getAttribute("href")).toBe("http://127.0.0.1:54321");

		const pub = view.getByRole("link", { name: /cat\.ports\.example/ });
		expect(pub.getAttribute("href")).toBe("https://cat.ports.example");
	});

	it("shows a logo tile only when the rig declares one", () => {
		const plain = render(
			<RigRunPage
				run={makeRun()}
				onRestart={async () => {}}
				onStop={() => {}}
				onAgain={() => {}}
				api={logApi}
			/>,
		);
		expect(plain.container.querySelector("img")).toBeNull();
		cleanup();
		const marked = render(
			<RigRunPage
				run={makeRun({ logo: true })}
				onRestart={async () => {}}
				onStop={() => {}}
				onAgain={() => {}}
				api={logApi}
			/>,
		);
		expect(
			marked.container.querySelector("img")?.getAttribute("src"),
		).toContain("/api/rigs/logo?group=vexml&rig=dev");
	});

	it("omits the public link for a local-only rig", () => {
		const view = render(
			<RigRunPage
				run={makeRun({
					exposure: "none",
					slot: null,
					ports: [
						{
							name: "web",
							port: 54321,
							local: "http://127.0.0.1:54321",
							remote: null,
						},
					],
				})}
				onRestart={async () => {}}
				onStop={() => {}}
				onAgain={() => {}}
				api={logApi}
			/>,
		);

		expect(view.queryByText("Public")).toBeNull();
	});

	it("shows waiting state before a self-exposed rig prints its URL, then shows the reported URL", () => {
		const waiting = render(
			<RigRunPage
				run={makeRun({
					exposure: "self",
					slot: null,
					ports: [
						{
							name: "web",
							port: 54321,
							local: "http://127.0.0.1:54321",
							remote: null,
						},
					],
				})}
				onRestart={async () => {}}
				onStop={() => {}}
				onAgain={() => {}}
				api={logApi}
			/>,
		);

		expect(waiting.getByText("Waiting for URL…")).toBeTruthy();
		cleanup();

		const ready = render(
			<RigRunPage
				run={makeRun({
					exposure: "self",
					slot: null,
					ports: [
						{
							name: "web",
							port: 54321,
							local: "http://127.0.0.1:54321",
							remote: "https://my-rig.example.dev",
						},
					],
				})}
				onRestart={async () => {}}
				onStop={() => {}}
				onAgain={() => {}}
				api={logApi}
			/>,
		);

		expect(
			ready
				.getByRole("link", { name: /127\.0\.0\.1:54321/ })
				.getAttribute("href"),
		).toBe("http://127.0.0.1:54321");
		expect(
			ready
				.getByRole("link", { name: /my-rig\.example\.dev/ })
				.getAttribute("href"),
		).toBe("https://my-rig.example.dev");
	});

	it("hides empty options and shows quiet metadata when preset, options, or worktree exist", () => {
		const plain = render(
			<RigRunPage
				run={makeRun()}
				onRestart={async () => {}}
				onStop={() => {}}
				onAgain={() => {}}
				api={logApi}
			/>,
		);
		expect(plain.queryByText("Options")).toBeNull();
		expect(plain.queryByText("none")).toBeNull();
		cleanup();

		const rich = render(
			<RigRunPage
				run={makeRun({
					tree: "calm-active-rigs",
					preset: "fast",
					values: { mode: "watch" },
				})}
				onRestart={async () => {}}
				onStop={() => {}}
				onAgain={() => {}}
				api={logApi}
			/>,
		);
		expect(rich.container.textContent).toContain("Preset: fast");
		expect(rich.container.textContent).toContain("mode=watch");
		expect(rich.container.textContent).toContain(
			"Stops when calm-active-rigs merges or is removed",
		);
	});
});

describe("RigRunPage actions and log disclosure", () => {
	it("places a quiet Stop button in the header without a sticky bottom bar", () => {
		let stopped = 0;
		const view = render(
			<RigRunPage
				run={makeRun()}
				onRestart={async () => {}}
				onStop={() => {
					stopped += 1;
				}}
				onAgain={() => {}}
				api={logApi}
			/>,
		);

		const stop = view.getByRole("button", { name: "Stop" });
		stop.click();
		expect(stopped).toBe(1);
		expect(stop.parentElement?.className ?? "").not.toContain("sticky");
	});

	it("shows Dismiss and Start again in the header when exited", () => {
		let dismissed = 0;
		let restarted = 0;
		const view = render(
			<RigRunPage
				run={makeRun({ state: "exited", exitCode: 1 })}
				onRestart={async () => {}}
				onStop={() => {
					dismissed += 1;
				}}
				onAgain={() => {
					restarted += 1;
				}}
				api={logApi}
			/>,
		);

		view.getByRole("button", { name: "Dismiss" }).click();
		view.getByRole("button", { name: "Start again" }).click();
		expect(dismissed).toBe(1);
		expect(restarted).toBe(1);
	});

	it("collapses the log to a preview when healthy and expands on click", async () => {
		const api = {
			runLog: async (_id: string, after: number) => ({
				lines:
					after === 0
						? [
								{ n: 1, text: "booting" },
								{ n: 2, text: "ready on 54321" },
							]
						: [],
				last: 2,
			}),
		};
		const view = render(
			<RigRunPage
				run={makeRun({ state: "healthy" })}
				onRestart={async () => {}}
				onStop={() => {}}
				onAgain={() => {}}
				api={api}
			/>,
		);

		const toggle = view.getByRole("button", { name: /Log/ });
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		await waitFor(() => {
			expect(toggle.textContent).toContain("ready on 54321");
			expect(toggle.textContent).toContain("2 lines");
		});
		expect(view.queryByText("booting")).toBeNull();

		fireEvent.click(toggle);
		expect(toggle.getAttribute("aria-expanded")).toBe("true");
		expect(view.getByText("booting")).toBeTruthy();
	});

	it.each(["starting", "unhealthy", "stopping", "exited"] as const)(
		"expands the log automatically while %s",
		(state) => {
			const view = render(
				<RigRunPage
					run={makeRun({ state })}
					onRestart={async () => {}}
					onStop={() => {}}
					onAgain={() => {}}
					api={logApi}
				/>,
			);
			const toggle = view.getByRole("button", { name: /Log/ });
			expect(toggle.getAttribute("aria-expanded")).toBe("true");
		},
	);

	it("disables Stop and Restart and shows Stopping while a run is stopping", () => {
		const view = render(
			<RigRunPage
				run={makeRun({ state: "stopping" })}
				onRestart={async () => {}}
				onStop={() => {}}
				onAgain={() => {}}
				api={logApi}
			/>,
		);
		const stop = view.getByRole("button", {
			name: "Stopping…",
		}) as HTMLButtonElement;
		const restart = view.getByRole("button", {
			name: "Restart",
		}) as HTMLButtonElement;
		expect(stop.disabled).toBe(true);
		expect(restart.disabled).toBe(true);
		expect(view.container.textContent).toContain("Stopping…");
	});
});

const logApi = {
	runLog: async () => ({ lines: [], last: 0 }),
};

function makeRun(overrides: Partial<RunView> = {}): RunView {
	return {
		id: "vexml/dev@main",
		group: "vexml",
		rig: "dev",
		label: "Playground",
		tree: "main",
		exposure: "tunnel",
		logo: false,
		slot: { word: "cat", emoji: "😸" },
		values: {},
		preset: null,
		state: "healthy",
		health: "GET / → 200",
		exitCode: null,
		startedAt: 0,
		endedAt: null,
		ports: [
			{
				name: "web",
				port: 54321,
				local: "http://127.0.0.1:54321",
				remote: "https://cat.ports.example",
			},
		],
		lastLine: null,
		...overrides,
	};
}
