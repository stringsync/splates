// A ship command as a project's CLI serves one, for the engine's tests that
// run real processes: `bun ship-command.ts <request>` from a directory whose
// files say what each step did. `slow` waits on `go` before it writes
// `slow.done`, so a test can kill the server while it is mid-step; `ask`
// asks for a code and writes what it is given.

import { serve, step, target } from "core/ship";
import { NodeFs } from "core/system";

const fs = new NodeFs();

const app = target({
	name: "app",
	plan: () => [
		step({
			id: "slow",
			does: "Wait for go, then mark slow done",
			done: async () => fs.exists("slow.done"),
			run: async (ctx) => {
				ctx.update("waiting for go");
				await ctx.sh("while [ ! -e go ]; do sleep 0.02; done");
				await fs.write("slow.done", "");
				ctx.update("went");
			},
		}),
		step({
			id: "ask",
			does: "Ask for a code and keep it",
			dependencies: ["slow"],
			done: async () => fs.exists("code"),
			run: async (ctx) => {
				await fs.write("code", await ctx.ask("Code?"));
			},
		}),
	],
});

await serve(app, process.argv.slice(2));
