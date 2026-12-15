import { describe, expect, it } from "bun:test";
import { Testing } from "@splates/server/testing";
import { splates } from "./splates";

describe("splates decisions CLI", () => {
	it("auto-backfills on first search, returns ranked prior art, and preserves trust-decisions.jsonl", async () => {
		await using testing = await Testing.open();
		testing.ps.cd(testing.root);
		const home = testing.ps.env("SPLATES_HOME");
		expect(home).toBeDefined();
		const trustPath = `${home}/trust-decisions.jsonl`;
		const trustLine = `${JSON.stringify({
			id: "cli-1",
			at: "2026-12-10T10:00:00.000Z",
			project: testing.root,
			kind: "visual",
			source: "question",
			outcome: "overturned",
			subject: "How much green should the waiting banner get?",
			picked: "Green icon and faint green background",
			instead: "Green icon only, neutral background",
			task: "archive-banner",
		})}\n`;
		await testing.fs.write(trustPath, trustLine);

		const deps = {
			log: testing.log,
			fs: testing.fs,
			ps: testing.ps,
			assets: testing.assets,
			secrets: testing.secrets,
		};

		testing.log.clear();
		await splates.run(deps, ["decisions", "search", "green waiting banner"]);
		const output = testing.out();
		expect(output).toContain("Green icon only, neutral background");
		expect(output).toContain(
			"Agent pick: Green icon and faint green background",
		);
		expect(output).toContain("task: archive-banner");

		// Explicit backfill is idempotent and leaves trust-decisions.jsonl untouched.
		testing.log.clear();
		await splates.run(deps, ["decisions", "backfill", "--json"]);
		const summary = JSON.parse(testing.out()) as {
			trustDecisions: number;
			totalIndexed: number;
		};
		expect(summary.trustDecisions).toBe(1);
		expect(summary.totalIndexed).toBe(1);
		expect(await testing.fs.read(trustPath)).toBe(trustLine);
	});
});
