import { describe, expect, it } from "bun:test";
import { enqueued } from "@splates/server/board";
import { Testing } from "@splates/server/testing";
import { splates } from "./splates";

describe("splates task add --staging-check", () => {
	it("holds the task for the target's next ship, out of the queue", async () => {
		await using testing = await Testing.open();
		testing.ps.cd(testing.root);
		testing.proc.env.SPLATES_CONVERSATION = "agent";
		const deps = {
			log: testing.log,
			fs: testing.fs,
			ps: testing.ps,
			assets: testing.assets,
			secrets: testing.secrets,
		};

		await splates.run(deps, [
			"task",
			"add",
			"Upload URLs cannot overwrite a recording on staging",
			"Upload a file, finish, then PUT again to the same URL: S3 answers 403.",
			"--slug",
			"check-upload-urls",
			"--staging-check",
			"app-staging",
		]);

		expect(testing.out()).toContain(
			"held as a staging check for the next ship of app-staging",
		);
		const added = (await testing.tasks.find(1)).state;
		// Added from the main tree, it checks what is merged there now.
		expect(added.stagingCheck).toEqual({
			target: "app-staging",
			commit: await testing.git.head(testing.root),
		});

		expect(() => enqueued(added, { by: "person" })).toThrow(
			"a staging check is started by the next ship of app-staging alone",
		);
	});
});
