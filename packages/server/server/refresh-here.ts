import type { Logger } from "core/log";
import type { Fs, Ps } from "core/system";
import { fail } from "../exit";
import { refresh } from "./refresh";

/** {@link refresh}es the tree the process stands in, a task's worktree included. */
export async function refreshHere(deps: {
	fs: Fs;
	ps: Ps;
	log: Logger;
}): Promise<void> {
	const cwd = deps.ps.cwd();
	const { exitCode, stdout } = await deps.ps.spawnCapture([
		"git",
		"-C",
		cwd,
		"rev-parse",
		"--show-toplevel",
	]);
	if (exitCode !== 0) {
		fail("usage", `not a git repository: ${cwd}`, { cwd });
	}
	await refresh({ ...deps, root: stdout.trim() });
}
