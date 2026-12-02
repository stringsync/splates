import {
	NodePs,
	type Ps,
	type SpawnCaptureResult,
	type SpawnOptions,
	type SpawnResult,
} from "core/system";

/** What a `Spawn` spawns through; the real process by default. */
interface ShellOptions {
	ps?: Ps;
}

/** How a command runs, beyond what a spawn takes. */
interface ShellRunOptions extends SpawnOptions {
	/** Runs it under `nice -n <nice>`, as a hook beside a merge gate does. */
	nice?: number;
}

/**
 * Runs the commands a repo configures (the lifecycle hooks) as shell strings
 * rather than argv, since that is how a repo writes them.
 */
class Spawn {
	private readonly ps: Ps;

	// This is the whole of what `merge` and `add` are allowed to do to the
	// process. Handing them a `Ps` instead would hand them `exit` and `cd` too.
	constructor(opts: ShellOptions = {}) {
		this.ps = opts.ps ?? new NodePs();
	}

	/** Captures output, for commands whose failure has to be reported back. */
	run(
		command: string,
		cwd: string,
		{ nice, ...opts }: ShellRunOptions = {},
	): Promise<SpawnCaptureResult> {
		return this.ps.spawnCapture(argv(command, nice), { ...opts, cwd });
	}

	/** Inherits stdio, for commands the agent should watch as they run. */
	stream(
		command: string,
		cwd: string,
		{ nice, ...opts }: ShellRunOptions = {},
	): Promise<SpawnResult> {
		return this.ps.spawn(argv(command, nice), { ...opts, cwd });
	}
}

function argv(command: string, nice: number | undefined): string[] {
	const sh = ["sh", "-c", command];
	return nice === undefined ? sh : ["nice", "-n", String(nice), ...sh];
}

export { Spawn as Shell };
