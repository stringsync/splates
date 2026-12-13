import { type Fs, NodeFs, NodePs, type Ps } from "core/system";
import {
	type Author,
	authorOf,
	fallbackIdentity,
	type GitIdentity,
} from "./git-identity";
import { processGit } from "./git-process";
import { NoopAuthor } from "./noop-author";

export interface GitResult {
	code: number;
	stdout: string;
	stderr: string;
}

/** Run Git in a checkout on this machine or a worker, preserving untrimmed output. */
export interface GitRunner {
	git(
		cwd: string,
		args: string[],
		env?: Record<string, string>,
	): Promise<GitResult>;
}

/** The files a `Git` reads itself rather than asking git. */
export type GitFiles = Pick<Fs, "exists" | "read">;

/** What a `Git` works through; the real ones by default. */
interface GitOptions {
	ps?: Ps;
	/** Where a worktree's git directory is read, on the machine git runs on. */
	fs?: GitFiles;
	/** Where git runs; a process through `ps` by default. */
	run?: GitRunner;
	/** Whose author commits are signed as where the machine git runs on has none of its own; `splates` without. */
	identity?: Author;
}

export class Git {
	private readonly fs: GitFiles;
	private readonly runner: GitRunner;
	private readonly identity: Author;

	constructor(
		/** The main worktree, where trunk lives. */
		readonly root: string,
		opts: GitOptions = {},
	) {
		this.fs = opts.fs ?? new NodeFs();
		this.runner = opts.run ?? processGit(opts.ps ?? new NodePs());
		this.identity = opts.identity ?? new NoopAuthor();
	}

	/** Who this machine's git commits as, from its config; null unless both name and email are set. */
	author(): Promise<GitIdentity | null> {
		return authorOf(this.runner, this.root);
	}

	/**
	 * The same repository's git, run the same way, as rooted at `root`: a
	 * clone's own, whose branches its main tree does not have.
	 */
	at(root: string): Git {
		return new Git(root, {
			fs: this.fs,
			run: this.runner,
			identity: this.identity,
		});
	}

	async run(cwd: string, ...args: string[]): Promise<GitResult> {
		const { code, stdout, stderr } = await this.runner.git(cwd, [
			// Background reads must not refresh the index while a merge writes it.
			// Required locks for writes are still taken by Git.
			"--no-optional-locks",
			...args,
		]);
		return { code, stdout: stdout.trim(), stderr: stderr.trim() };
	}

	/** Run Git with additional environment variables. Pass credentials in `env`, never in arguments. */
	async runWith(
		cwd: string,
		args: string[],
		env: Record<string, string>,
	): Promise<GitResult> {
		const { code, stdout, stderr } = await this.runner.git(
			cwd,
			args,
			// It never asks for a password: one with nothing to sign in with
			// fails instead of hanging.
			{ GIT_TERMINAL_PROMPT: "0", ...env },
		);
		return { code, stdout: stdout.trim(), stderr: stderr.trim() };
	}

	async out(cwd: string, ...args: string[]): Promise<string> {
		const result = await this.run(cwd, ...args);
		if (result.code !== 0) {
			throw new Error(
				`git ${args.join(" ")}: ${result.stderr || result.stdout}`,
			);
		}
		return result.stdout;
	}

	async branchExists(branch: string): Promise<boolean> {
		// A loose ref is answer enough, and a file is far cheaper than a git
		// process; finding none, the branch may yet be packed, so git decides.
		if (await this.fs.exists(`${this.root}/.git/refs/heads/${branch}`)) {
			return true;
		}
		const { code } = await this.run(
			this.root,
			"rev-parse",
			"--verify",
			"--quiet",
			`refs/heads/${branch}`,
		);
		return code === 0;
	}

	/**
	 * The branch `origin/HEAD` points at, or null when the repo has no such ref:
	 * no remote, or a clone that never fetched it.
	 */
	async defaultBranch(): Promise<string | null> {
		const { code, stdout } = await this.run(
			this.root,
			"symbolic-ref",
			"--short",
			"refs/remotes/origin/HEAD",
		);
		return code === 0 ? stdout.replace(/^origin\//, "") || null : null;
	}

	/**
	 * The branch checked out at `cwd`, or null where there is none: a detached
	 * HEAD, or a directory outside any repository. Any other failure throws, so
	 * it is not mistaken for being off a task's branch.
	 */
	async currentBranch(cwd: string): Promise<string | null> {
		const { code, stdout, stderr } = await this.run(
			cwd,
			"symbolic-ref",
			"--quiet",
			"--short",
			"HEAD",
		);
		if (code === 0) {
			return stdout;
		}
		// --quiet makes a detached HEAD exit 1 and say nothing
		if (code === 1 || stderr.includes("not a git repository")) {
			return null;
		}
		throw new Error(`git symbolic-ref HEAD: ${stderr || stdout}`);
	}

	head(cwd: string): Promise<string> {
		return this.out(cwd, "rev-parse", "HEAD");
	}

	shortHead(cwd: string): Promise<string> {
		return this.out(cwd, "rev-parse", "--short", "HEAD");
	}

	async porcelain(cwd: string): Promise<string[]> {
		return lines(await this.out(cwd, "status", "--porcelain"));
	}

	async conflictedPaths(cwd: string): Promise<string[]> {
		const out = await this.out(
			cwd,
			"diff",
			"--name-only",
			"--diff-filter=U",
		).catch(() => "");
		return lines(out);
	}

	async commitsAhead(trunk: string, branch: string): Promise<number | null> {
		const result = await this.run(
			this.root,
			"rev-list",
			"--count",
			`${trunk}..${branch}`,
		);
		return result.code === 0 ? Number(result.stdout) : null;
	}

	/** When `ref`'s latest commit was committed, as ISO 8601; null when git cannot say. */
	async committedAt(ref: string): Promise<string | null> {
		const { code, stdout } = await this.run(
			this.root,
			"log",
			"-1",
			"--format=%cI",
			ref,
			"--",
		);
		return code === 0 && stdout.trim() !== "" ? stdout.trim() : null;
	}

	/**
	 * The message of each commit on `branch` since it left `trunk`, oldest
	 * first; null when git cannot say.
	 */
	async commitMessages(
		trunk: string,
		branch: string,
	): Promise<string[] | null> {
		const result = await this.run(
			this.root,
			"log",
			"--reverse",
			"--format=%B%x00",
			`${trunk}..${branch}`,
		);
		return result.code === 0
			? result.stdout
					.split("\0")
					.map((each) => each.trim())
					.filter(Boolean)
			: null;
	}

	/**
	 * What the commit `sha` changed against its first parent, as a unified
	 * diff; null when it names no commit here. Untrimmed, like `diff`.
	 */
	async commitDiff(sha: string): Promise<string | null> {
		const { code, stdout } = await this.runner.git(this.root, [
			"--no-optional-locks",
			"show",
			"--format=",
			"--no-color",
			"--no-ext-diff",
			"-m",
			"--first-parent",
			`${sha}^{commit}`,
		]);
		return code === 0 ? stdout : null;
	}

	/**
	 * What `branch` changed since it left `trunk`, as a unified diff, along
	 * with all the work still uncommitted in `worktree` when there is one, new
	 * files git does not track yet among it; `uncommitted` names the paths
	 * that have some. Untrimmed, since a diff's lines keep their leading spaces.
	 */
	async diff(
		trunk: string,
		branch: string,
		worktree: string | null,
	): Promise<{ text: string; uncommitted: string[] } | null> {
		// During a rebase, HEAD is detached on the new base while `branch`
		// still points at the pre-rebase tip; diffing from the branch's old
		// merge-base against the rebased worktree would pull in every commit
		// that landed on `trunk` since the branch forked.
		const base = await this.run(
			worktree ?? this.root,
			"merge-base",
			trunk,
			worktree === null ? branch : "HEAD",
		);
		if (base.code !== 0) {
			return null;
		}
		const raw = (cwd: string, ...args: string[]) =>
			this.runner.git(cwd, [
				"--no-optional-locks",
				"diff",
				"--no-color",
				"--no-ext-diff",
				...args,
			]);
		const { code: exitCode, stdout } = await raw(
			worktree ?? this.root,
			base.stdout,
			// Without a worktree, the branch's tip stands in for the tree.
			...(worktree === null ? [branch] : []),
		);
		if (exitCode !== 0) {
			return null;
		}
		if (worktree === null) {
			return { text: stdout, uncommitted: [] };
		}
		// A merge or remove can take the worktree away mid-read, which reads as
		// no worktree at all rather than an error.
		const changes = await this.worktreeChanges(worktree);
		if (changes === null) {
			return null;
		}
		let text = stdout;
		for (const path of changes.untracked) {
			// Exits 1 because the two differ, which is the point.
			const added = await raw(worktree, "--no-index", "--", "/dev/null", path);
			text += added.stdout;
		}
		return {
			text,
			uncommitted: [...new Set([...changes.edited, ...changes.untracked])],
		};
	}

	/**
	 * Every path `branch` touches since it left `trunk`, plus what is still
	 * uncommitted in `worktree` when there is one: an agent mid-task has usually
	 * committed nothing yet, and its edits are the overlap that matters most.
	 */
	async changedFiles(
		trunk: string,
		branch: string,
		worktree: string | null,
	): Promise<string[] | null> {
		const committed = await this.run(
			this.root,
			"diff",
			"--name-only",
			"--no-renames",
			"-z",
			`${trunk}...${branch}`,
		);
		if (committed.code !== 0) {
			return null;
		}
		const paths = committed.stdout.split("\0").filter(Boolean);
		if (worktree !== null) {
			const changes = await this.worktreeChanges(worktree);
			paths.push(...(changes?.edited ?? []), ...(changes?.untracked ?? []));
		}
		return [...new Set(paths)].sort();
	}

	/**
	 * What `worktree` has uncommitted, from one `git status` (each git a
	 * command starts costs more than the reading it does): `edited`, the
	 * tracked paths that differ from HEAD, staged or not, a rename as both its
	 * old and new path; `untracked`, each new file git does not ignore. Null
	 * when git cannot say, as when a merge or remove took the worktree away.
	 */
	async worktreeChanges(
		worktree: string,
	): Promise<{ edited: string[]; untracked: string[] } | null> {
		// Untrimmed: each entry's leading status columns can be a space.
		const { code, stdout } = await this.runner.git(worktree, [
			"--no-optional-locks",
			"status",
			"--porcelain",
			"-z",
			"--untracked-files=all",
			"--no-renames",
		]);
		if (code !== 0) {
			return null;
		}
		const edited: string[] = [];
		const untracked: string[] = [];
		for (const entry of stdout.split("\0")) {
			if (entry.length < 4) {
				continue;
			}
			(entry.startsWith("??") ? untracked : edited).push(entry.slice(3));
		}
		return { edited, untracked };
	}

	/**
	 * Every path a person might point an agent at in the tree at `cwd`: the
	 * files git tracks, the new ones it does not ignore, and each directory
	 * above them, which ends in `/`. Sorted, relative to the tree's root.
	 */
	async paths(cwd: string): Promise<string[]> {
		const files = lines(
			await this.out(
				cwd,
				"ls-files",
				"--cached",
				"--others",
				"--exclude-standard",
			),
		);
		const found = new Set(files);
		for (const file of files) {
			const parts = file.split("/");
			for (let depth = 1; depth < parts.length; depth++) {
				found.add(`${parts.slice(0, depth).join("/")}/`);
			}
		}
		return [...found].sort();
	}

	/**
	 * The latest `count` commits on `ref`, newest first, each with the paths
	 * it changed. Empty when `ref` names nothing, as in a repo with no commit.
	 */
	async log(ref: string, count: number): Promise<Commit[]> {
		const { code, stdout } = await this.run(
			this.root,
			"log",
			`-${count}`,
			"--name-only",
			"--format=%x1e%H%x1f%aI%x1f%an%x1f%s",
			ref,
			"--",
		);
		if (code !== 0) {
			return [];
		}
		return stdout
			.split("\x1e")
			.filter((record) => record.trim() !== "")
			.map((record) => {
				const [head = "", ...files] = record.trim().split("\n");
				const [hash = "", at = "", author = "", subject = ""] =
					head.split("\x1f");
				return {
					hash,
					at,
					author,
					subject,
					files: files.filter((file) => file !== ""),
				};
			});
	}

	/** Every path git tracks at `ref`, or none when `ref` names nothing. */
	async files(ref: string): Promise<string[]> {
		const { code, stdout } = await this.run(
			this.root,
			"ls-tree",
			"-r",
			"--name-only",
			ref,
		);
		return code === 0 ? lines(stdout) : [];
	}

	async rebase(cwd: string, onto: string): Promise<GitResult> {
		return this.run(
			cwd,
			...(await fallbackIdentity(this.runner, cwd, this.identity)),
			"rebase",
			onto,
		);
	}

	/** Applies `commit` on top of the checkout at `cwd`, signed as a rebase is. */
	async cherryPick(cwd: string, commit: string): Promise<GitResult> {
		return this.run(
			cwd,
			...(await fallbackIdentity(this.runner, cwd, this.identity)),
			"cherry-pick",
			commit,
		);
	}

	resetHard(cwd: string, commit: string): Promise<GitResult> {
		return this.run(cwd, "reset", "--hard", commit);
	}

	checkout(branch: string): Promise<GitResult> {
		return this.run(this.root, "checkout", branch);
	}

	mergeFfOnly(cwd: string, branch: string): Promise<GitResult> {
		return this.run(cwd, "merge", "--ff-only", branch);
	}

	/**
	 * The worktree with `branch` checked out, or null when no worktree has it.
	 * Git allows one worktree per branch and that is the only place the branch
	 * can be advanced, so this is where a fast-forward has to happen.
	 */
	async worktreeFor(branch: string): Promise<string | null> {
		const listing = await this.out(
			this.root,
			"worktree",
			"list",
			"--porcelain",
		);
		let path: string | null = null;
		for (const line of listing.split("\n")) {
			if (line.startsWith("worktree ")) {
				path = line.slice("worktree ".length);
			} else if (line === `branch refs/heads/${branch}`) {
				return path;
			}
		}
		return null;
	}

	addWorktree(branch: string, path: string, from: string): Promise<GitResult> {
		return this.run(this.root, "worktree", "add", "-b", branch, path, from);
	}

	removeWorktree(path: string): Promise<GitResult> {
		return this.run(this.root, "worktree", "remove", path, "--force");
	}

	/** Drops metadata for worktrees whose directories are gone. */
	pruneWorktrees(): Promise<GitResult> {
		return this.run(this.root, "worktree", "prune");
	}

	deleteBranch(branch: string): Promise<GitResult> {
		return this.run(this.root, "branch", "-D", branch);
	}

	/**
	 * Commits everything in the tree at `cwd`, new files git does not ignore
	 * among it, as `message`, skipping the repo's commit hooks: a checkpoint
	 * saves work as it stands, finished or not.
	 */
	async commitAll(cwd: string, message: string): Promise<GitResult> {
		const added = await this.run(cwd, "add", "--all");
		return added.code === 0
			? this.commit(cwd, "--no-verify", "--quiet", "-m", message)
			: added;
	}

	/**
	 * `git commit` with `args`, signed as `splates` when the machine has no
	 * identity of its own, as a worker made fresh has none: a configured one
	 * is never overridden.
	 */
	private async commit(cwd: string, ...args: string[]): Promise<GitResult> {
		return this.run(
			cwd,
			...(await fallbackIdentity(this.runner, cwd, this.identity)),
			"commit",
			...args,
		);
	}

	/**
	 * Folds every commit the branch at `cwd` has that `base` lacks into one,
	 * `message`, running the repo's commit hooks as any commit does. Null when
	 * it has none to fold; on a failed commit, the branch is put back as it was.
	 */
	async squash(
		cwd: string,
		base: string,
		message: string,
	): Promise<GitResult | null> {
		const fork = await this.run(cwd, "merge-base", base, "HEAD");
		if (fork.code !== 0) {
			return fork;
		}
		const head = await this.head(cwd);
		if (fork.stdout === head) {
			return null;
		}
		const reset = await this.run(cwd, "reset", "--soft", fork.stdout);
		if (reset.code !== 0) {
			return reset;
		}
		const committed = await this.commit(cwd, "--quiet", "-m", message);
		if (committed.code !== 0) {
			await this.run(cwd, "reset", "--soft", head);
		}
		return committed;
	}

	/** The URL `remote` fetches from, or null when there is no such remote. */
	async remoteUrl(remote: string): Promise<string | null> {
		const { code, stdout } = await this.run(
			this.root,
			"remote",
			"get-url",
			remote,
		);
		return code === 0 && stdout !== "" ? stdout : null;
	}

	/** Which of `paths` git tracks at `ref`. */
	async tracked(ref: string, paths: string[]): Promise<string[]> {
		const { code, stdout } = await this.run(
			this.root,
			"ls-tree",
			"--name-only",
			ref,
			"--",
			...paths,
		);
		return code === 0 ? lines(stdout) : [];
	}

	/** Push refs with additional arguments and environment variables; fails if credentials are missing. */
	push(
		cwd: string,
		args: string[],
		env: Record<string, string> = {},
	): Promise<GitResult> {
		return this.runWith(cwd, ["push", ...args], env);
	}

	/** `git fetch` with `args`, signing in as `push` does. */
	fetch(
		cwd: string,
		args: string[],
		env: Record<string, string> = {},
	): Promise<GitResult> {
		return this.runWith(cwd, ["fetch", "--quiet", "--no-tags", ...args], env);
	}

	/**
	 * The commit each of `refs` is at on `remote`, by ref, leaving out those
	 * it lacks; null when the remote cannot be read.
	 */
	async remoteHeads(
		remote: string,
		refs: string[],
	): Promise<Map<string, string> | null> {
		const { code, stdout } = await this.runWith(
			this.root,
			["ls-remote", remote, ...refs],
			{},
		);
		if (code !== 0) {
			return null;
		}
		const heads = new Map<string, string>();
		for (const line of lines(stdout.trim())) {
			const [commit, ref] = line.split("\t");
			if (commit && ref) {
				heads.set(ref, commit);
			}
		}
		return heads;
	}

	/** Whether `ancestor` is `commit` or reached from it. */
	async isAncestor(ancestor: string, commit: string): Promise<boolean> {
		const { code } = await this.run(
			this.root,
			"merge-base",
			"--is-ancestor",
			ancestor,
			commit,
		);
		return code === 0;
	}

	/** Whether this repository has `commit`'s object. */
	async hasCommit(commit: string): Promise<boolean> {
		const { code } = await this.run(
			this.root,
			"cat-file",
			"-e",
			`${commit}^{commit}`,
		);
		return code === 0;
	}

	/** The one `.git` every worktree of this repo shares. */
	async commonDir(): Promise<string> {
		const path = await this.out(
			this.root,
			"rev-parse",
			"--path-format=absolute",
			"--git-common-dir",
		);
		if (!path) {
			throw new Error("git rev-parse --git-common-dir returned an empty path");
		}
		return path;
	}

	/**
	 * The git directory belonging to a worktree, or null if it has none: the
	 * one a linked worktree's `.git` file points at, or a clone's own `.git`.
	 */
	async worktreeGitDir(worktree: string): Promise<string | null> {
		// Guessing this from the worktree's basename would be wrong: git dedupes
		// those names, so the directory is not always named after the worktree.
		const dotGit = `${worktree}/.git`;
		if (await this.fs.exists(`${dotGit}/HEAD`)) {
			return dotGit;
		}
		const raw = await this.fs.read(dotGit).catch(() => "");
		return raw.trim().replace(/^gitdir:\s*/, "") || null;
	}

	/** Half-finished merges and rebases a resuming agent is standing in. */
	async interruptedOps(worktree: string): Promise<string[]> {
		const dir = await this.worktreeGitDir(worktree);
		if (dir === null) {
			return [];
		}
		const checks: Array<[string, string]> = [
			["rebase-merge", "rebase in progress"],
			["rebase-apply", "rebase in progress"],
			["MERGE_HEAD", "merge in progress"],
			["CHERRY_PICK_HEAD", "cherry-pick in progress"],
		];
		const found: string[] = [];
		for (const [entry, description] of checks) {
			if (await this.fs.exists(`${dir}/${entry}`)) {
				found.push(description);
			}
		}
		return [...new Set(found)];
	}
}

function lines(out: string): string[] {
	return out === "" ? [] : out.split("\n");
}

/** One commit as `Git.log` reads it. */
interface Commit {
	hash: string;
	/** When it was written, as ISO 8601. */
	at: string;
	author: string;
	/** Its message's first line. */
	subject: string;
	/** The paths it changed, repo-relative. */
	files: string[];
}

export { processGit } from "./git-process";
