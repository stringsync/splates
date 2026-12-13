import { beforeEach, describe, expect, it } from "bun:test";
// `screen` is deliberately unused: it binds to `document.body` when this module
// is imported, which happens before `./dom` registers one. The queries that
// `render` hands back bind on call instead.
import { Board, NO_BOARD } from "./board";
import { ImagePreviewsContext } from "./image-previews";
import { linkElsewhere, linkTasks, Markdown } from "./markdown";
import { joinImageRuns } from "./media";
import { NamedContext } from "./mentioned";
import { knowFocused } from "./project-places";
import { act, fireEvent, render, waitFor, within } from "./testing-library";

describe("Markdown", () => {
	// An App test run before this one in the same worker may have focused another
	// project; these name wren and vexml as projects other than this one.
	beforeEach(() => knowFocused("splates"));

	it("renders a heading at its own level", () => {
		const page = render(<Markdown text={"# alpha\n\n## Goal\nland it\n"} />);

		expect(page.getByRole("heading", { level: 1 }).textContent).toBe("alpha");
		expect(page.getByRole("heading", { level: 2 }).textContent).toBe("Goal");
	});

	it("keeps lines that wrap in one paragraph", () => {
		const { container } = render(
			<Markdown text={"one or two lines:\nwhat done means.\n"} />,
		);

		expect(container.querySelectorAll("p")).toHaveLength(1);
	});

	it("gives a checklist item a disabled checkbox, ticked when the box was", () => {
		const { container } = render(
			<Markdown text={"- [ ] the rest\n- [x] landed\n"} />,
		);

		const boxes = [...container.querySelectorAll("input")];

		expect(boxes.map((box) => box.checked)).toEqual([false, true]);
		expect(boxes.every((box) => box.disabled)).toBe(true);
		expect(container.textContent).toContain("the rest");
	});

	it("renders a plain bullet without a checkbox", () => {
		const { container } = render(<Markdown text={"- a bullet\n"} />);

		expect(container.querySelector("li")?.textContent).toBe("a bullet");
		expect(container.querySelector("input")).toBeNull();
	});

	it("nests lists", () => {
		const { container } = render(
			<Markdown text={"- outer\n  - inner\n- next\n"} />,
		);

		expect(container.querySelectorAll("ul ul li")).toHaveLength(1);
		expect(container.querySelectorAll("ul > li")).toHaveLength(3);
	});

	it("renders a table", () => {
		const { container } = render(
			<Markdown text={"| a | b |\n| - | - |\n| 1 | 2 |\n"} />,
		);

		expect(
			[...container.querySelectorAll("td")].map((cell) => cell.textContent),
		).toEqual(["1", "2"]);
		expect(
			new Set(
				[...container.querySelectorAll("[data-slot]")].map((each) =>
					each.getAttribute("data-slot"),
				),
			),
		).toEqual(
			new Set([
				"table-container",
				"table",
				"table-header",
				"table-body",
				"table-row",
				"table-head",
				"table-cell",
			]),
		);
	});

	it("renders a fenced block as code, verbatim", () => {
		const { container } = render(
			<Markdown text={"```ts\nconst x = 1;\n```\n"} />,
		);

		expect(container.querySelector("pre code")?.textContent).toBe(
			"const x = 1;",
		);
	});

	it("renders inline code, bold and italics inside a line", () => {
		const { container } = render(
			<Markdown text={"run `splates list` for **every** *task*\n"} />,
		);

		expect(container.querySelector("code")?.textContent).toBe("splates list");
		expect(container.querySelector("strong")?.textContent).toBe("every");
		expect(container.querySelector("em")?.textContent).toBe("task");
	});

	it("links http destinations in a new tab, so the page keeps its place", () => {
		const { container } = render(
			<Markdown text={"open [the page](http://localhost:4269)"} />,
		);

		const link = container.querySelector("a");

		expect(link?.textContent).toBe("the page");
		expect(link?.getAttribute("href")).toBe("http://localhost:4269");
		expect(link?.getAttribute("target")).toBe("_blank");
		expect(link?.getAttribute("rel")).toContain("noopener");
	});

	it("links a bare URL", () => {
		const { container } = render(
			<Markdown text={"see https://example.com/a?b=1 for more"} />,
		);

		expect(container.querySelector("a")?.getAttribute("href")).toBe(
			"https://example.com/a?b=1",
		);
	});

	it("never makes a javascript: link clickable", () => {
		const { container } = render(
			<Markdown text={"[click](javascript:alert(1))"} />,
		);

		expect(container.querySelector("a[href]")).toBeNull();
	});

	it("renders markup in the source as text instead of elements", () => {
		const { container } = render(
			<Markdown text={"- [ ] drop <script>alert(1)</script>\n"} />,
		);

		expect(container.querySelector("script")).toBeNull();
		expect(container.querySelector("li")?.textContent?.trim()).toBe(
			"drop <script>alert(1)</script>",
		);
	});

	it("names an image by absolute path once the server says splates holds no such file", () => {
		const { container } = render(
			<Markdown text={"![the header](/abs/a.png)"} />,
		);

		// The page asked, and the 404 brought the alt text back.
		expect(container.querySelector("img")).toBeNull();
		expect(container.textContent).toContain("the header: unavailable");
		expect(container.textContent).not.toContain("splates attach");
	});

	it("plays a recording by absolute path", () => {
		const { container } = render(<Markdown text={"![the run](/abs/a.webm)"} />);

		expect(container.querySelector("video")?.getAttribute("src")).toBe(
			`/api/file?${new URLSearchParams({ path: "/abs/a.webm" })}`,
		);
	});

	it("names an image rather than loading one off this machine, or in a glimpse", () => {
		const remote = render(
			<Markdown text={"![tracker](https://example.com/a.png)"} />,
		);
		expect(remote.container.querySelector("img")).toBeNull();
		expect(remote.container.textContent).toBe("[tracker]");

		const glimpse = render(
			<Markdown text={"![the header](/abs/a.png)"} preview />,
		);
		expect(glimpse.container.querySelector("img")).toBeNull();
		expect(glimpse.container.textContent).toBe("[the header]");
	});

	it("opens a recording in a lightbox that steps through the document's media", async () => {
		const page = render(
			<Markdown
				text={"![first run](/abs/a.webm)\n\n![second run](/abs/b.mp4)"}
			/>,
		);

		await act(async () =>
			fireEvent.click(
				page.getByRole("button", { name: "Fullscreen first run" }),
			),
		);
		const lightbox = await waitFor(() => page.getByRole("dialog"));
		expect(lightbox.textContent).toContain("first run1 of 2");

		await act(async () => fireEvent.keyDown(lightbox, { key: "ArrowRight" }));
		expect(lightbox.textContent).toContain("second run2 of 2");
		expect(lightbox.querySelector("video")?.getAttribute("src")).toBe(
			`/api/file?${new URLSearchParams({ path: "/abs/b.mp4" })}`,
		);

		await act(async () =>
			fireEvent.click(page.getByRole("button", { name: "next" })),
		);
		expect(lightbox.textContent).toContain("first run1 of 2");

		await act(async () =>
			fireEvent.click(page.getByRole("button", { name: "close" })),
		);
		await waitFor(() => expect(page.queryByRole("dialog")).toBeNull());
	});

	it("draws a run of recordings as inline playable cards alongside prose", () => {
		const page = render(
			<Markdown
				text={
					"Look:\n\n![the band](/abs/a.webm)\n\n![the page](/abs/b.mp4)\n![the desk](/abs/c.mov)\n\nThen this.\n\n![lone](/abs/d.webm)"
				}
			/>,
		);

		expect(page.container.querySelectorAll("video")).toHaveLength(4);
		expect(
			page.getByRole("button", { name: "Fullscreen the band" }),
		).toBeTruthy();
		expect(
			page.getByRole("button", { name: "Fullscreen the page" }),
		).toBeTruthy();
		expect(
			page.getByRole("button", { name: "Fullscreen the desk" }),
		).toBeTruthy();
		expect(page.getByRole("button", { name: "Fullscreen lone" })).toBeTruthy();
		expect(page.container.textContent).toContain("Then this.");
	});

	it("renders recordings inline even when image previews are collapsed, opening the lightbox on Fullscreen", async () => {
		const page = render(
			<ImagePreviewsContext value={false}>
				<Markdown
					text={"![first run](/abs/a.webm)\n\n![second run](/abs/b.mp4)"}
				/>
			</ImagePreviewsContext>,
		);

		expect(
			page.queryByRole("button", { name: "view 2 recordings" }),
		).toBeNull();
		expect(page.container.querySelectorAll("video")).toHaveLength(2);
		expect(
			[...page.container.querySelectorAll("video")].every(
				(video) => video.controls,
			),
		).toBe(true);

		await act(async () =>
			fireEvent.click(
				page.getByRole("button", { name: "Fullscreen second run" }),
			),
		);
		const lightbox = await waitFor(() => page.getByRole("dialog"));
		expect(lightbox.textContent).toContain("second run2 of 2");
	});

	it("steps through a document's media from the lightbox's thumbnails", async () => {
		const page = render(
			<Markdown text={"![one](/abs/a.webm)\n\n![two](/abs/b.webm)"} />,
		);

		await act(async () =>
			fireEvent.click(page.getByRole("button", { name: "Fullscreen one" })),
		);
		const lightbox = await waitFor(() => page.getByRole("dialog"));
		expect(lightbox.textContent).toContain("one1 of 2");

		await act(async () =>
			fireEvent.click(
				within(lightbox).getByRole("button", { name: "show two" }),
			),
		);
		expect(lightbox.textContent).toContain("two2 of 2");
		expect(
			within(lightbox)
				.getByRole("button", { name: "show two" })
				.getAttribute("aria-current"),
		).toBe("true");
	});

	it("joins only image lines at one indent, leaving code alone", () => {
		expect(joinImageRuns("![a](/a.png)\n\n![b](/b.png)\ntext")).toBe(
			"![a](/a.png) ![b](/b.png)\ntext",
		);
		expect(
			joinImageRuns("- (a) one\n  ![a](/a.png)\n- (b) two\n  ![b](/b.png)"),
		).toBe("- (a) one\n  ![a](/a.png)\n- (b) two\n  ![b](/b.png)");
		expect(joinImageRuns("![a](/a.png)\n    ![b](/b.png)")).toBe(
			"![a](/a.png)\n    ![b](/b.png)",
		);
	});

	it("renders one line inline, its emphasis and code, without a paragraph", () => {
		const { container } = render(
			<Markdown text="Keep `src/upload.ts` **as is**?" inline />,
		);

		expect(container.querySelector("p")).toBeNull();
		expect(container.querySelector("code")?.textContent).toBe("src/upload.ts");
		expect(container.querySelector("strong")?.textContent).toBe("as is");
	});

	it("draws a link as its text when unlinked, for inside a control", () => {
		const { container } = render(
			<Markdown text="See [the docs](https://example.com)" inline unlinked />,
		);

		expect(container.querySelector("a")).toBeNull();
		expect(container.textContent).toBe("See the docs");
	});
	it("links a task's branch in prose or as inline code alone", () => {
		expect(
			linkTasks("Merged task/fix-login, then `task/fix-login-page`."),
		).toBe(
			"Merged [fix-login](#task=fix-login), then [fix-login-page](#task=fix-login-page).",
		);
	});

	it("leaves a bare name, a path, a longer command and a code block", () => {
		const text =
			"fix-login, `fix-login`, `git checkout task/fix-login`, src/task/fix-login, task/fix-login.ts, [x](#task=fix-login)\n\n```\ntask/fix-login\n```";

		expect(linkTasks(text)).toBe(text);
	});
	it("draws a task's branch as its chip, which opens a live or finished task", () => {
		const opened: string[] = [];
		const page = render(
			<Board
				value={{
					...NO_BOARD,
					linked: true,
					tasks: ["fix-login"],
					openTask: (task) => opened.push(task),
				}}
			>
				<Markdown text="Landed `task/fix-login` after task/gone-now." />
			</Board>,
		);

		fireEvent.click(page.getByTitle("fix-login"));

		fireEvent.click(page.getByTitle("gone-now"));

		expect(opened).toEqual(["fix-login", "gone-now"]);
		expect(page.container.querySelector("code")).toBeNull();
	});
	it("links a #N another project's slug names, however it is written", () => {
		expect(
			linkElsewhere(
				"Waits on wren task #404, Wren#405 and #vexml #6.",
				PROJECTS,
			),
		).toBe(
			"Waits on [wren \\#404](#todo-404&project=wren), [wren \\#405](#todo-405&project=wren) and [vexml \\#6](#todo-6&project=vexml).",
		);
	});

	it("leaves a bare #N, an unknown name and code", () => {
		const text = "#12, other #13, `wren #404`";

		expect(linkElsewhere(text, PROJECTS)).toBe(text);
	});
	it("names the project in a link to that project's board, the todo open", () => {
		const page = render(
			<NamedContext
				value={{
					projects: [{ slug: "wren", root: "/r/wren" }],
					paths: new Set(),
					tree: null,
					resolving: { paths: false, projects: false },
				}}
			>
				<Board value={{ ...NO_BOARD, linked: true }}>
					<Markdown text="Waits on wren #404, then #12." />
				</Board>
			</NamedContext>,
		);

		const link = page.getByTitle("#404 in wren, another project");
		expect(link.textContent).toBe("wren#404");
		const href = new URL(link.getAttribute("href") ?? "");
		expect(href.searchParams.get("project")).toBe("wren");
		expect(href.hash).toBe("#todos/404");
		// This project's #12, archived since the board has no such todo.
		expect(page.getByTitle("#12 is archived: merged or removed")).toBeTruthy();
	});
	it("opens a notice from a task whose record is gone", () => {
		const page = render(
			<Board value={{ ...NO_BOARD, linked: true }}>
				<Markdown text="See #12." />
			</Board>,
		);

		fireEvent.click(page.getByTitle("#12 is archived: merged or removed"));

		expect(page.getByRole("dialog", { name: "#12 is archived" })).toBeTruthy();
	});
	it("draws a d2 fence as a diagram and leaves other fences as code", () => {
		const d2 = render(<Markdown text={"```d2\na -> b\n```"} />);
		expect(d2.container.querySelector("pre.border")).not.toBeNull();
		const ts = render(<Markdown text={"```ts\nlet a\n```"} />);
		expect(ts.container.querySelectorAll("pre.border")).toHaveLength(0);
		expect(ts.container.querySelector("pre")).not.toBeNull();
	});
});

const PROJECTS = [{ slug: "wren" }, { slug: "vexml" }];
