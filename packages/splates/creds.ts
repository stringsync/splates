import {
	type CredPolicy,
	DEFAULT_POLICY,
	PROVIDERS,
	parseTtlDuration,
} from "@splates/server/creds";
import { fail } from "@splates/server/exit";
import { repository } from "@splates/server/records";
import type { SplatesDeps } from "@splates/server/server";
import { cli } from "core/cmd";
import { color } from "core/log";
import { z } from "zod";
import { here } from "./flags";

/** `splates creds`, which the root cli mounts after `splates lane`. */
export const splatesCreds = cli<SplatesDeps>("creds").description(
	"creds an agent needs a person for, such as an API token: request one saying what it is for, with instructions for getting it, which the Creds page of `splates server` shows for the person to paste, then wait for it; the value goes into the system's store (the macOS Keychain, Windows Credential Manager, a Linux secret service), never to the agent, and code reads it through core/creds",
);

splatesCreds
	.command("request")
	.use(repository({ needs: "own" }))
	.description(
		"ask a person for a cred, saying why it is needed and what it will be used for, with markdown instructions for getting it; returns at once, and does nothing when the store already keeps it unless --replace; run from a worktree, it records the task asking",
	)
	.arg("name", z.string(), {
		description: "what it is kept as, an environment variable's name",
	})
	.option("purpose", z.string(), {
		default: "",
		description:
			"why it is needed and what it will be used for, in a sentence the person reads before getting it",
	})
	.option("instructions", z.string(), {
		default: "",
		description:
			"how to get it, in markdown: where to go, what to pick, what to paste",
	})
	.option("device", z.boolean(), {
		default: false,
		description:
			"keep it for every project on this device, as for a person's own account, rather than this project alone",
	})
	.option("provider", z.optional(z.enum(PROVIDERS)), {
		description: "who keeps it: `system`, the machine's own store",
	})
	.option("replace", z.boolean(), {
		default: false,
		description:
			"ask again although one is kept, since the kept one does not work; --purpose and --instructions left off are those of the last request",
	})
	.option("ttl", z.optional(z.string()), {
		description:
			"expire and delete the secret value after a duration, such as 1h, 24h, or 7d",
	})
	.option("until-task-ends", z.boolean(), {
		default: false,
		description:
			"expire and delete the secret value automatically when this task merges or is removed",
	})
	.action(async (opts, ctx) => {
		const scope = opts.device ? "device" : "project";
		const provider = opts.provider ?? "system";
		const task = await here(ctx);
		const policy = requestPolicy(
			opts.name,
			opts.ttl,
			opts["until-task-ends"],
			task,
		);
		const request = await ctx.journal.record(
			"creds request",
			null,
			async () =>
				ctx.creds.request(opts.name, {
					scope,
					provider,
					purpose: opts.purpose,
					instructions: opts.instructions,
					task,
					replace: opts.replace,
					policy,
				}),
			(asked) => ({ name: opts.name, asked: asked !== null }),
		);
		if (request === null) {
			ctx.log.info(
				`${color.green("kept")} ${opts.name} in ${ctx.creds.label(scope, provider)}: nothing to ask`,
			);
			return;
		}
		const expiry = policyLabel(request.policy);
		ctx.log.info(
			`${color.yellow("requested")} ${opts.name}  ${color.dim(request.purpose)}${expiry === "" ? "" : color.dim(`  (${expiry})`)}`,
		);
		ctx.log.error(
			`It shows on the Creds page of \`splates server\`. Wait on \`splates signal wait <project>/cred.saved/${opts.name}\` until it is saved.`,
		);
	});

splatesCreds
	.command("clear")
	.use(repository({ needs: "own" }))
	.description(
		"wipe a cred's secret value from the local secret store while keeping its entry, instructions, and live-window history",
	)
	.arg("name", z.string(), {
		description: "the cred's name",
	})
	.option("device", z.boolean(), {
		default: false,
		description: "clear from the device store rather than the project store",
	})
	.option("provider", z.optional(z.enum(PROVIDERS)), {
		description: "who keeps it: `system`, the machine's own store",
	})
	.action(async (opts, ctx) => {
		const scope = opts.device ? "device" : "project";
		const provider = opts.provider ?? "system";
		const cleared = await ctx.journal.record(
			"creds clear",
			null,
			() => ctx.creds.clear(opts.name, scope, provider, "manual"),
			() => ({ name: opts.name, scope, reason: "manual" }),
		);
		if (cleared) {
			ctx.log.info(
				`${color.yellow("cleared")} ${opts.name} from ${ctx.creds.label(scope, provider)}`,
			);
		} else {
			ctx.log.info(
				`${color.dim("not kept")} ${opts.name} in ${ctx.creds.label(scope, provider)}: nothing to clear`,
			);
		}
	});

splatesCreds
	.command("history")
	.use(repository({ needs: "read" }))
	.description(
		"show the append-only live-window diagnostic trail for one cred or all creds; never prints any secret value",
	)
	.arg("name", z.string(), {
		default: "",
		description: "optional cred name to filter by",
	})
	.option("json", z.boolean(), { default: false, description: "emit JSON" })
	.action(async (opts, ctx) => {
		const windows = await ctx.creds.history(
			opts.name === "" ? undefined : opts.name,
		);
		if (opts.json) {
			ctx.log.info(JSON.stringify(windows, null, 2));
			return;
		}
		if (windows.length === 0) {
			ctx.log.info(color.dim("no cred history"));
			return;
		}
		for (const each of windows) {
			const status =
				each.clearedAt === null
					? color.green("active")
					: color.dim(
							`cleared ${each.clearedAt}${each.clearReason === null ? "" : ` (${each.clearReason})`}`,
						);
			const meta = [
				`${each.provider} ${each.scope}`,
				policyLabel(each.policy),
				each.task === null ? "" : `task ${each.task}`,
				each.savedBy === null ? "" : `by ${each.savedBy}`,
			]
				.filter((part) => part !== "")
				.join("  ");
			ctx.log.info(
				`${each.name}  saved ${each.savedAt}  ${status}${meta === "" ? "" : `  ${color.dim(meta)}`}`,
			);
		}
	});

splatesCreds
	.command("list")
	.use(repository({ needs: "read" }))
	.description(
		"the creds requested and still open, every cred the project's store and the device's keep, and cleared creds, by name; never a value",
	)
	.option("json", z.boolean(), { default: false, description: "emit JSON" })
	.action(async (opts, ctx) => {
		const open = (await ctx.creds.requests()).filter(
			(each) => each.status === "open",
		);
		const kept = await ctx.creds.kept();
		const cleared = await ctx.creds.cleared();
		if (opts.json) {
			ctx.log.info(JSON.stringify({ requested: open, kept, cleared }, null, 2));
			return;
		}
		for (const each of open) {
			const expiry = policyLabel(each.policy);
			ctx.log.info(
				`${color.yellow("requested")} ${each.name}  ${color.dim(each.scope)}${each.task === null ? "" : color.dim(`  by ${each.task}`)}${expiry === "" ? "" : color.dim(`  ${expiry}`)}`,
			);
			if (each.purpose !== "") {
				ctx.log.info(`          ${each.purpose}`);
			}
		}
		for (const each of kept) {
			const expiry = policyLabel(each.policy);
			ctx.log.info(
				`${color.green("kept")}      ${each.name}  ${color.dim(`${each.provider} ${each.scope}`)}${each.savedBy === null ? "" : color.dim(`  saved by ${each.savedBy}`)}${expiry === "" ? "" : color.dim(`  ${expiry}`)}`,
			);
		}
		for (const each of cleared) {
			const detail =
				each.lastWindow?.clearedAt !== undefined &&
				each.lastWindow.clearedAt !== null
					? `${each.lastWindow.clearReason ?? "cleared"} at ${each.lastWindow.clearedAt}`
					: "cleared";
			ctx.log.info(
				`${color.dim("cleared")}   ${each.name}  ${color.dim(`${each.provider} ${each.scope}  ${detail}`)}`,
			);
		}
		if (open.length === 0 && kept.length === 0 && cleared.length === 0) {
			ctx.log.info(color.dim("no creds requested or kept"));
		}
	});

function requestPolicy(
	name: string,
	ttl: string | undefined,
	untilTaskEnds: boolean,
	task: string | null,
): CredPolicy {
	if (ttl !== undefined && untilTaskEnds) {
		fail("usage", "use either --ttl or --until-task-ends, not both", { name });
	}
	if (ttl !== undefined) {
		return { kind: "ttl", ttlMs: parseTtlDuration(ttl), expiresAt: null };
	}
	if (untilTaskEnds) {
		if (task === null) {
			fail(
				"usage",
				"--until-task-ends must be run from inside a task worktree",
				{ name },
			);
		}
		return { kind: "task", task };
	}
	return DEFAULT_POLICY;
}

function policyLabel(policy: CredPolicy): string {
	if (policy.kind === "ttl") {
		return policy.expiresAt === null
			? `ttl ${Math.round(policy.ttlMs / 1000)}s`
			: `expires ${policy.expiresAt}`;
	}
	if (policy.kind === "task") {
		return `until ${policy.task} ends`;
	}
	return "";
}
