import { dirname, resolve } from "node:path";
import { Scanner } from "@tailwindcss/oxide";
import { NodeFs } from "core/system";
import { compile } from "tailwindcss";
import { MIC_PAGE, MIC_PAGE_HTML } from "../mic-page";

/** The control page's routes, to spread into `Bun.serve`'s: `/` is the page. */
export function controlRoutes(): Record<string, () => Promise<Response>> {
	// The page is built on the first request and kept for every later one.
	const serve = (part: keyof ControlPage, type: string) => async () =>
		new Response((await controlPage())[part], {
			headers: { "content-type": `${type}; charset=utf-8` },
		});
	return {
		"/": serve("html", "text/html"),
		"/control.js": serve("js", "text/javascript"),
		"/control.css": serve("css", "text/css"),
		[MIC_PAGE]: async () =>
			new Response(MIC_PAGE_HTML, { headers: { "content-type": "text/html" } }),
	};
}

/** The control page, built: its shell, its script with React in it, and its stylesheet with Tailwind compiled. */
export interface ControlPage {
	html: string;
	js: string;
	css: string;
}

const here = import.meta.dir;

const fs = new NodeFs();

let built: Promise<ControlPage> | undefined;

function controlPage(): Promise<ControlPage> {
	built ??= buildControl();
	return built;
}

/** Builds the control page in memory, ready to serve. */
export async function buildControl(): Promise<ControlPage> {
	// A build writes the script and stylesheet ahead (`--out`), and they sit
	// beside this file, so there is nothing to build from source.
	const prebuilt = await readPrebuilt();
	return prebuilt ?? buildFromSource();
}

async function buildFromSource(): Promise<ControlPage> {
	// rec runs from source in whatever folder the person starts it in, so the
	// build cannot lean on a `bunfig.toml` there: the script goes through
	// `Bun.build` and the stylesheet through Tailwind's compiler, both from
	// this folder.
	const [js, css, html] = await Promise.all([
		script(),
		styles(),
		fs.read(`${here}/index.html`),
	]);
	return { html, js, css };
}

async function readPrebuilt(): Promise<ControlPage | undefined> {
	const js = `${here}/control.js`;
	const css = `${here}/control.css`;
	if (!(await fs.exists(js)) || !(await fs.exists(css))) {
		return undefined;
	}
	const html = await fs.read(`${here}/index.html`);
	return { js: await fs.read(js), css: await fs.read(css), html };
}

/** Writes the built page into `dir`: `control.js`, `control.css` and `index.html`. */
export async function writeControl(dir: string): Promise<void> {
	const { html, js, css } = await buildFromSource();
	await fs.mkdir(dir);
	await Promise.all([
		fs.write(`${dir}/control.js`, js),
		fs.write(`${dir}/control.css`, css),
		fs.write(`${dir}/index.html`, html),
	]);
}

async function script(): Promise<string> {
	const built = await Bun.build({
		entrypoints: [`${here}/main.tsx`],
		target: "browser",
		define: { "process.env.NODE_ENV": '"production"' },
		minify: true,
		throw: false,
	});
	const output = built.outputs.find(({ kind }) => kind === "entry-point");
	if (!built.success || !output) {
		throw new Error(
			`the control page did not build:\n${built.logs.map(String).join("\n")}`,
		);
	}
	return output.text();
}

/** The stylesheet, with only the utilities the page uses. */
async function styles(): Promise<string> {
	const compiler = await compile(await fs.read(`${here}/styles.css`), {
		base: here,
		loadStylesheet: async (id: string, from: string) => {
			const path = id.startsWith(".")
				? resolve(from, id)
				: await stylesheet(id);
			return {
				path,
				base: dirname(path),
				content: await fs.read(path),
			};
		},
	});
	return compiler.build(new Scanner({ sources: compiler.sources }).scan());
}

/**
 * Where a stylesheet package's CSS is: its `style` export, which Bun's
 * resolver does not follow, so the package is found by walking up to it.
 */
async function stylesheet(id: string): Promise<string> {
	for (let dir = here; ; dir = dirname(dir)) {
		const root = `${dir}/node_modules/${id}`;
		const manifest = `${root}/package.json`;
		if (await fs.exists(manifest)) {
			const { exports, style } = JSON.parse(await fs.read(manifest));
			return resolve(root, exports?.["."]?.style ?? style ?? "index.css");
		}
		if (dir === dirname(dir)) {
			throw new Error(`no stylesheet package '${id}' above ${here}`);
		}
	}
}

if (import.meta.main) {
	const flag = Bun.argv.indexOf("--out");
	const out = Bun.argv[flag + 1];
	if (flag < 0 || !out) {
		throw new Error("usage: bun control/build.ts --out <dir>");
	}
	await writeControl(resolve(out));
}
