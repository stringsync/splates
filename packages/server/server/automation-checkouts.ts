import type { Ps } from "core/system";
import type { Git } from "../git";
import { lastLines } from "../ship/shell";

/** How long readying an automation's checkout (its `postCheckout`) may take. */
const READY_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Each automation run's checkout as a detached git worktree at
 * `<worktreeRoot>/.automations/<name>`, beside the task worktrees, on trunk's
 * tip and readied with the repository's `postCheckout`, so nothing a hook
 * does to its files reaches the main tree.
 */
export class AutomationCheckouts {
	constructor(
		private readonly git: Git,
		private readonly ps: Pick<Ps, "spawnCapture">,
		/** Where task worktrees live; automation checkouts go in its `.automations`. */
		private readonly worktreeRoot: string,
		/** Run in a new checkout via `sh -c`, as `splates add` runs it. */
		private readonly postCheckout: string | null,
		/** Trunk's branch, and the remote that owns it when there is one. */
		private readonly trunk: { branch: string; remote: string | null },
	) {}

	/** Where checkout `name` goes. */
	path(name: string): string {
		return `${this.worktreeRoot}/.automations/${name}`;
	}

	/**
	 * A new checkout `name` on trunk's tip, readied: the remote's trunk when
	 * the project has one, since a merge pushes there and the main tree's own
	 * branch can lag, else the local branch. Throws, leaving none, when git or
	 * `postCheckout` fails.
	 */
	async ready(name: string): Promise<string> {
		const path = this.path(name);
		// One a crash left behind, or whose directory went, would stop git adding it.
		await this.git.removeWorktree(path);
		await this.git.pruneWorktrees();
		const added = await this.git.run(
			this.git.root,
			"worktree",
			"add",
			"--detach",
			path,
			await this.tip(),
		);
		if (added.code !== 0) {
			throw new Error(lastLines(added.stderr || added.stdout));
		}
		if (this.postCheckout) {
			const ran = await this.ps.spawnCapture(["sh", "-c", this.postCheckout], {
				cwd: path,
				stdin: "",
				timeoutMs: READY_TIMEOUT_MS,
			});
			if (ran.exitCode !== 0) {
				await this.git.removeWorktree(path);
				throw new Error(
					`"${this.postCheckout}" exited ${ran.exitCode}: ${lastLines(ran.stderr || ran.stdout)}`,
				);
			}
		}
		return path;
	}

	/**
	 * Runs `work` in a new checkout `name`, removing it once `work` settles,
	 * whether it passed or threw.
	 */
	async within<T>(
		name: string,
		work: (path: string) => Promise<T>,
	): Promise<T> {
		const path = await this.ready(name);
		try {
			return await work(path);
		} finally {
			await this.release(name);
		}
	}

	/** Removes checkout `name`; none there is fine. */
	async release(name: string): Promise<void> {
		const removed = await this.git.removeWorktree(this.path(name));
		if (removed.code !== 0 && (await this.names()).includes(name)) {
			throw new Error(removed.stderr || removed.stdout);
		}
	}

	/** The names of the automation checkouts git knows of. */
	async names(): Promise<string[]> {
		const prefix = `${this.path("")}`;
		const listing = await this.git.out(
			this.git.root,
			"worktree",
			"list",
			"--porcelain",
		);
		return listing
			.split("\n")
			.filter((line) => line.startsWith(`worktree ${prefix}`))
			.map((line) => line.slice(`worktree ${prefix}`.length))
			.filter((name) => name !== "" && !name.includes("/"));
	}

	/** Removes each checkout `keep` says no to, as at start-up after a crash. */
	async sweep(keep: (name: string) => Promise<boolean>): Promise<string[]> {
		await this.git.pruneWorktrees();
		const removed: string[] = [];
		for (const name of await this.names()) {
			if (!(await keep(name))) {
				await this.release(name);
				removed.push(name);
			}
		}
		return removed;
	}

	private async tip(): Promise<string> {
		const { branch, remote } = this.trunk;
		if (remote !== null) {
			const tracked = await this.git.run(
				this.git.root,
				"rev-parse",
				"--verify",
				"--quiet",
				`refs/remotes/${remote}/${branch}^{commit}`,
			);
			if (tracked.code === 0 && tracked.stdout.trim() !== "") {
				return tracked.stdout.trim();
			}
		}
		return (
			await this.git.out(this.git.root, "rev-parse", `${branch}^{commit}`)
		).trim();
	}
}
