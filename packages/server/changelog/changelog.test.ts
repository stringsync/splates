import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeFs } from "core/system";
import { ChangelogRoutes } from "./changelog-routes";

describe("ChangelogRoutes", () => {
	test("lists each changelog folder's pending entries and releases with media links", async () => {
		const root = await repo();
		const routes = new ChangelogRoutes(new NodeFs(), root);
		const page = await (await routes.changelog()).json();
		expect(page.projects).toHaveLength(1);
		const [vexml] = page.projects;
		expect(vexml.name).toBe("vexml");
		expect(vexml.unreleased).toEqual({
			count: 1,
			bump: "patch",
			groups: [
				{
					title: "Fixed",
					items: [
						{
							text: "**Slurs clear accidentals.** Wider air.",
							attachments: [
								{
									kind: "media",
									src: "/api/changelog/media?folder=vexml&file=slur.png",
									alt: "A slur",
									gif: false,
								},
							],
						},
					],
				},
			],
		});
		expect(
			vexml.releases.map((each: { version: string }) => each.version),
		).toEqual(["2.0.5", "2.0.4"]);
		expect(vexml.releases[0].date).toBe("2026-12-02");
		expect(vexml.releases[1]).toMatchObject({
			intro: "Maintenance release.",
			groups: [],
		});
		expect(vexml.releases[0].groups[0]).toEqual({
			title: "Added",
			items: [
				{
					text: "**Live editing.** Edits re-engrave.",
					attachments: [
						{
							kind: "media",
							src: "/api/changelog/media?folder=vexml&file=live.gif",
							alt: "Editing live",
							gif: true,
						},
						{ kind: "code", language: "ts", code: "import { x } from 'y';" },
					],
				},
			],
		});
		await rm(root, { recursive: true, force: true });
	});

	test("serves media inside a changelog's media folder and nothing outside it", async () => {
		const root = await repo();
		const routes = new ChangelogRoutes(new NodeFs(), root);
		const media = (folder: string, file: string) =>
			routes.changelogMedia(
				new Request(
					`http://localhost/api/changelog/media?${new URLSearchParams({ folder, file })}`,
				),
			);
		expect(await (await media("vexml", "slur.png")).text()).toBe("png");
		expect((await media("vexml", "../../../secret.txt")).status).toBe(404);
		expect((await media("..", "secret.txt")).status).toBe(404);
		expect((await media("vexml", "missing.png")).status).toBe(404);
		await mkdir(join(root, "vexml", "changelog", "media", "nested"));
		expect((await media("vexml", "nested")).status).toBe(404);
		await rm(root, { recursive: true, force: true });
	});
});

async function repo(): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "changelog-"));
	const dir = join(root, "vexml", "changelog");
	await mkdir(join(dir, "unreleased"), { recursive: true });
	await mkdir(join(dir, "releases"), { recursive: true });
	await mkdir(join(dir, "internal"), { recursive: true });
	await mkdir(join(dir, "media"), { recursive: true });
	await mkdir(join(root, "core"), { recursive: true });
	await writeFile(
		join(dir, "unreleased", "slur.md"),
		"---\nbump: patch\ncategory: fixed\n---\n\n**Slurs clear accidentals.** Wider air.\n\n![A slur](../media/slur.png)\n",
	);
	await writeFile(
		join(dir, "releases", "2.0.5.md"),
		[
			"## 2.0.5 (2026-12-02)",
			"",
			"### Added",
			"",
			"- **Live editing.** Edits re-engrave.",
			"",
			'  <img src="../media/live.gif" alt="Editing live">',
			"",
			"  ```ts",
			"  import { x } from 'y';",
			"  ```",
			"",
			"### Fixed",
			"",
			"- Beams.",
		].join("\n"),
	);
	await writeFile(
		join(dir, "releases", "2.0.4.md"),
		"## 2.0.4\n\nMaintenance release.\n",
	);
	await writeFile(
		join(dir, "internal", "2.0.5.md"),
		"## 2.0.5\n\n- Internal.\n",
	);
	await writeFile(join(dir, "media", "slur.png"), "png");
	await writeFile(join(root, "secret.txt"), "secret");
	return root;
}
