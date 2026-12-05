import { resolve } from "node:path";
import { fail } from "@splates/server/exit";
import { shapeProblems } from "@splates/server/plans";
import type { SplatesDeps } from "@splates/server/server";
import { cli } from "core/cmd";
import { z } from "zod";

/** `splates card`, which the root cli mounts. */
export const splatesCard = cli<SplatesDeps>("card").description(
	"the cards the `splates server` page draws from a reply's Markdown",
);

splatesCard
	.command("check")
	.description(
		"read a draft reply and say which card Markdown in it will not draw as a card, one line each with how to write it, as `splates server` tells an agent at the end of its turn with `[SPLATES CARD CHECK]`; prints `ok` and exits 0 when every card draws, else exits with `checks_failed`. Pipe a draft in with `/dev/stdin` as the file",
	)
	.arg("file", z.string(), {
		description: "the draft reply, or /dev/stdin",
	})
	.action(async (opts, ctx) => {
		const path = resolve(ctx.ps.cwd(), opts.file);
		const bytes = await ctx.fs.readBytes(path).catch(() => undefined);
		if (bytes === undefined) {
			fail("usage", `cannot read ${path}`, { file: path });
		}
		const problems = shapeProblems(new TextDecoder().decode(bytes));
		if (problems.length === 0) {
			ctx.log.info("ok");
			return;
		}
		fail("checks_failed", problems.map((each) => `- ${each}`).join("\n"), {
			problems,
		});
	});
