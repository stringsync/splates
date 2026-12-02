import { Credentials, credentialName, type SecretStore } from "core/creds";
import { Duration, SystemWallClock } from "core/time";
import { fail } from "../exit";
import type { Document, Storage } from "../storage";
import { credKey, normalizePolicy, parseCredKey } from "./policy";
import {
	type ClearedCred,
	type ClearReason,
	type CredPolicy,
	type CredRequest,
	type CredsFile,
	type CredWindow,
	DEFAULT_POLICY,
	FILE,
	type KeptCred,
	type ReapedCred,
} from "./requests";
import {
	cannotReach,
	type Provider,
	SCOPES,
	type Scope,
	type SecretStores,
} from "./stores";

const wallClock = new SystemWallClock();

const FILE_KEY = "creds.json";

/** How often `wait` reads the record again. */
const _POLL = Duration.secs(2);

/**
 * A project's creds: the requests agents make for them, which `splates server`
 * shows on its Creds page for a person to fill, and the two stores they are
 * kept in, the project's and the device's, as `bin/mono creds` keeps them. A value
 * goes into a store and never comes out through here but to code reading it
 * through `credentials`, so no agent, page or log ever holds it.
 */
export class Creds {
	/** The record of requests, policies, cleared entries, and history, updated under `creds.lock`. */
	readonly #record: Document<CredsFile>;

	constructor(
		/** The project's, holding `creds.json`. */
		storage: Storage,
		private readonly stores: Record<Scope, SecretStore>,
	) {
		this.#record = storage.document(FILE_KEY, {
			schema: FILE,
			lock: "creds.lock",
		});
	}

	/** The project's creds, kept in `stores`. */
	static async open(
		storage: Storage,
		root: string,
		stores: SecretStores,
	): Promise<Creds> {
		return new Creds(storage, {
			project: await stores.project(root),
			device: stores.device,
		});
	}

	/**
	 * Where code reads a cred's value: the project's store, then the device's. Never the
	 * environment, so a stray export is not what splates reads.
	 */
	get credentials(): Credentials {
		return new Credentials([this.stores.project, this.stores.device]);
	}

	/** Who can keep a cred here, the system's first. */
	get providers(): Provider[] {
		return ["system"];
	}

	/** Every request, open or not, the latest first. */
	async requests(): Promise<CredRequest[]> {
		const { requests } = await this.read();
		return requests.toSorted((left, right) =>
			right.requestedAt.localeCompare(left.requestedAt),
		);
	}

	/**
	 * Asks a person for `name`, saying what for, kept in `scope`'s store once they save it.
	 * Asks nothing, returning null, when that store already keeps it, unless
	 * `replace` says the value kept there does not work, and then a purpose or
	 * instructions left off are those of the last request for `name`.
	 */
	async request(
		name: string,
		{
			scope,
			provider = "system",
			purpose,
			instructions,
			task,
			replace = false,
			policy = DEFAULT_POLICY,
		}: {
			scope: Scope;
			provider?: Provider;
			purpose: string;
			instructions: string;
			task: string | null;
			replace?: boolean;
			policy?: CredPolicy;
		},
	): Promise<CredRequest | null> {
		usable(name);
		if (replace && (purpose.trim() === "" || instructions.trim() === "")) {
			const { requests } = await this.read();
			const last = requests.find((each) => each.name === name);
			purpose = purpose.trim() === "" ? (last?.purpose ?? "") : purpose;
			instructions =
				instructions.trim() === "" ? (last?.instructions ?? "") : instructions;
		}
		if (purpose.trim() === "") {
			fail(
				"usage",
				`say why ${name} is needed and what it will be used for with --purpose`,
				{ name },
			);
		}
		if (instructions.trim() === "") {
			fail(
				"usage",
				`say how to get ${name} with --instructions: where to go, what to pick, what to paste`,
				{ name },
			);
		}
		if (!replace && (await this.has(provider, scope, name))) {
			return null;
		}
		const request: CredRequest = {
			name,
			scope,
			provider,
			purpose: purpose.trim(),
			instructions: instructions.trim(),
			task,
			status: "open",
			requestedAt: new Date(wallClock.now()).toISOString(),
			policy,
		};
		await this.change((file) => {
			file.requests = [
				...file.requests.filter((each) => each.name !== name),
				request,
			];
		});
		return request;
	}

	/**
	 * Keeps `value` as `name`, filling its request if one is open, in the
	 * request's scope, in `provider` if given, else the request's, and else
	 * `scope` and the system's. `by` names the tool saving it, for
	 * the page to say; a person's own save says nothing.
	 */
	async save(
		name: string,
		value: string,
		{
			scope,
			provider,
			by = null,
			policy,
			task,
			now = new Date(wallClock.now()),
		}: {
			scope?: Scope;
			provider?: Provider;
			by?: string | null;
			policy?: CredPolicy;
			task?: string | null;
			now?: Date;
		} = {},
	): Promise<Scope> {
		usable(name);
		if (value.trim() === "") {
			fail("usage", `no value given for ${name}: nothing saved`, { name });
		}
		let kept: Scope = scope ?? "project";
		let keptBy: Provider = "system";
		const nowIso = now.toISOString();
		await this.change(async (file) => {
			const open = file.requests.find(
				(each) => each.name === name && each.status === "open",
			);
			kept = open?.scope ?? kept;
			keptBy = provider ?? open?.provider ?? "system";
			const key = credKey(keptBy, kept, name);
			const chosenPolicy =
				policy ?? open?.policy ?? file.policies[key] ?? DEFAULT_POLICY;
			const resolvedPolicy = normalizePolicy(chosenPolicy, now, true);
			await reach(this.store(keptBy, kept), (store) =>
				store.set(name, value.trim()),
			);
			if (open !== undefined) {
				open.status = "saved";
			}
			if (by === null) {
				delete file.savedBy[key];
			} else {
				file.savedBy[key] = by;
			}
			file.policies[key] = resolvedPolicy;
			delete file.cleared[key];
			closeOpenWindows(file, keptBy, kept, name, nowIso, "replaced");
			const resolvedTask =
				task ??
				(resolvedPolicy.kind === "task" ? resolvedPolicy.task : null) ??
				open?.task ??
				null;
			file.windows.push({
				name,
				scope: kept,
				provider: keptBy,
				savedAt: nowIso,
				clearedAt: null,
				policy: resolvedPolicy,
				task: resolvedTask,
				savedBy: by,
				clearReason: null,
			});
		});
		return kept;
	}

	/** Turns down the open request for `name`, so its agent stops waiting. */
	async dismiss(name: string): Promise<void> {
		await this.change((file) => {
			const open = file.requests.find(
				(each) => each.name === name && each.status === "open",
			);
			if (open === undefined) {
				fail("not_found", `no open request for ${name}`, { name });
			}
			open.status = "dismissed";
		});
	}

	/**
	 * Wipes `name`'s secret value from the local secret store while keeping the
	 * entry, recipe, and live-window history in the Cleared list.
	 */
	async clear(
		name: string,
		scope: Scope,
		provider: Provider = "system",
		reason: ClearReason = "manual",
		now = new Date(wallClock.now()),
	): Promise<boolean> {
		usable(name);
		let cleared = false;
		await this.change(async (file) => {
			cleared = await this.clearInFile(
				file,
				provider,
				scope,
				name,
				reason,
				now,
			);
		});
		return cleared;
	}

	/** Updates the expiry policy for `name` in `provider`'s `scope` store. */
	async setPolicy(
		name: string,
		scope: Scope,
		provider: Provider = "system",
		policy: CredPolicy,
		now = new Date(wallClock.now()),
	): Promise<CredPolicy> {
		usable(name);
		const normalized = normalizePolicy(policy, now, false);
		await this.change((file) => {
			const key = credKey(provider, scope, name);
			file.policies[key] = normalized;
			for (const win of file.windows) {
				if (
					win.provider === provider &&
					win.scope === scope &&
					win.name === name &&
					win.clearedAt === null
				) {
					win.policy = normalized;
					if (normalized.kind === "task") {
						win.task = normalized.task;
					}
				}
			}
			const existingCleared = file.cleared[key];
			if (existingCleared !== undefined) {
				existingCleared.policy = normalized;
			}
		});
		return normalized;
	}

	/**
	 * Permanently removes `name` from the secret store and hides it from the
	 * Cleared list while keeping its past live windows in the append-only trail.
	 */
	async deleteEntry(
		name: string,
		scope: Scope,
		provider: Provider = "system",
		now = new Date(wallClock.now()),
	): Promise<boolean> {
		usable(name);
		let deleted = false;
		const nowIso = now.toISOString();
		await this.change(async (file) => {
			deleted = await reach(this.store(provider, scope), (store) =>
				store.delete(name),
			);
			const key = credKey(provider, scope, name);
			const closed = closeOpenWindows(
				file,
				provider,
				scope,
				name,
				nowIso,
				"removed",
			);
			if (deleted && !closed) {
				file.windows.push({
					name,
					scope,
					provider,
					savedAt: nowIso,
					clearedAt: nowIso,
					policy: file.policies[key] ?? DEFAULT_POLICY,
					task: null,
					savedBy: file.savedBy[key] ?? null,
					clearReason: "removed",
				});
			}
			delete file.savedBy[key];
			delete file.policies[key];
			delete file.cleared[key];
		});
		return deleted;
	}

	/** Deletes `name` from `provider`'s `scope` store; whether there was one. */
	async remove(
		name: string,
		scope: Scope,
		provider: Provider = "system",
	): Promise<boolean> {
		return this.deleteEntry(name, scope, provider);
	}

	/**
	 * Deletes all expired TTL creds and finished-task creds from their stores,
	 * moving them to Cleared and closing their live windows.
	 */
	async reapExpired(
		activeTasks: ReadonlySet<string>,
		{
			now = new Date(wallClock.now()),
			reasonOverride,
		}: { now?: Date; reasonOverride?: ClearReason } = {},
	): Promise<ReapedCred[]> {
		const reaped: ReapedCred[] = [];
		await this.change(async (file) => {
			for (const [key, policy] of Object.entries(file.policies)) {
				const parsed = parseCredKey(key);
				if (parsed === null) {
					continue;
				}
				let reason: ClearReason | null = null;
				if (
					policy.kind === "ttl" &&
					policy.expiresAt !== null &&
					Date.parse(policy.expiresAt) <= now.getTime()
				) {
					reason = reasonOverride ?? "ttl";
				} else if (policy.kind === "task" && !activeTasks.has(policy.task)) {
					reason = reasonOverride ?? "task_removed";
				}
				if (reason === null) {
					continue;
				}
				const didClear = await this.clearInFile(
					file,
					parsed.provider,
					parsed.scope,
					parsed.name,
					reason,
					now,
				);
				if (didClear) {
					reaped.push({
						name: parsed.name,
						scope: parsed.scope,
						provider: parsed.provider,
						reason,
					});
				}
			}
		});
		return reaped;
	}

	/** Reaps every cred bound to `task` when that task merges or is removed. */
	async reapTask(
		task: string,
		reason: "task_merged" | "task_removed",
		now = new Date(wallClock.now()),
	): Promise<ReapedCred[]> {
		const reaped: ReapedCred[] = [];
		await this.change(async (file) => {
			for (const [key, policy] of Object.entries(file.policies)) {
				if (policy.kind !== "task" || policy.task !== task) {
					continue;
				}
				const parsed = parseCredKey(key);
				if (parsed === null) {
					continue;
				}
				const didClear = await this.clearInFile(
					file,
					parsed.provider,
					parsed.scope,
					parsed.name,
					reason,
					now,
				);
				if (didClear) {
					reaped.push({
						name: parsed.name,
						scope: parsed.scope,
						provider: parsed.provider,
						reason,
					});
				}
			}
		});
		return reaped;
	}

	/**
	 * Every cred the stores keep, each provider's project store first, by name.
	 * Parameter Store out of reach lists nothing rather than hide the rest.
	 */
	async kept(): Promise<KeptCred[]> {
		const file = await this.read();
		const kept: KeptCred[] = [];
		for (const provider of this.providers) {
			for (const scope of SCOPES) {
				const names = await this.storeNames(provider, scope);
				for (const name of names) {
					const key = credKey(provider, scope, name);
					const matching = matchingWindows(file.windows, provider, scope, name);
					const active = matching.findLast((each) => each.clearedAt === null);
					kept.push({
						name,
						scope,
						provider,
						savedBy: file.savedBy[key] ?? null,
						policy: file.policies[key] ?? DEFAULT_POLICY,
						aliveSince: active?.savedAt ?? null,
						historyCount: matching.length,
					});
				}
			}
		}
		return kept;
	}

	/** Every cleared cred still visible on the Creds page, newest cleared first. */
	async cleared(): Promise<ClearedCred[]> {
		const file = await this.read();
		const activeKeys = new Set<string>();
		for (const provider of this.providers) {
			for (const scope of SCOPES) {
				const names = await this.storeNames(provider, scope);
				for (const name of names) {
					activeKeys.add(credKey(provider, scope, name));
				}
			}
		}
		const entries: { clearedAt: string; item: ClearedCred }[] = [];
		for (const [key, record] of Object.entries(file.cleared)) {
			if (activeKeys.has(key)) {
				continue;
			}
			const matching = matchingWindows(
				file.windows,
				record.provider,
				record.scope,
				record.name,
			);
			const hasRecipe =
				record.purpose.trim() !== "" || record.instructions.trim() !== "";
			entries.push({
				clearedAt: record.clearedAt,
				item: {
					name: record.name,
					scope: record.scope,
					provider: record.provider,
					savedBy: record.savedBy,
					policy: file.policies[key] ?? record.policy,
					lastWindow: matching.at(-1) ?? null,
					historyCount: matching.length,
					recipe: hasRecipe
						? {
								purpose: record.purpose,
								instructions: record.instructions,
								task: record.task,
							}
						: null,
				},
			});
		}
		return entries
			.toSorted((left, right) => right.clearedAt.localeCompare(left.clearedAt))
			.map(({ item }) => item);
	}

	/** Append-only live-window trail, newest first; optionally filtered by name/scope/provider. */
	async history(
		name?: string,
		filter?: { scope?: Scope; provider?: Provider },
	): Promise<CredWindow[]> {
		const { windows } = await this.read();
		return windows
			.filter(
				(each) =>
					(name === undefined || name === "" || each.name === name) &&
					(filter?.scope === undefined || each.scope === filter.scope) &&
					(filter?.provider === undefined || each.provider === filter.provider),
			)
			.toReversed();
	}

	/** What a person calls a store, as in "the macOS Keychain". */
	label(scope: Scope, provider: Provider = "system"): string {
		return this.store(provider, scope).label;
	}

	private async clearInFile(
		file: CredsFile,
		provider: Provider,
		scope: Scope,
		name: string,
		reason: ClearReason,
		now: Date,
	): Promise<boolean> {
		const key = credKey(provider, scope, name);
		const nowIso = now.toISOString();
		const deleted = await reach(this.store(provider, scope), (store) =>
			store.delete(name),
		);
		const closed = closeOpenWindows(
			file,
			provider,
			scope,
			name,
			nowIso,
			reason,
		);
		if (!deleted && !closed) {
			return false;
		}
		const policy = file.policies[key] ?? DEFAULT_POLICY;
		const savedBy = file.savedBy[key] ?? null;
		const lastRequest = file.requests.find((each) => each.name === name);
		const prevCleared = file.cleared[key];
		const task =
			(policy.kind === "task" ? policy.task : null) ??
			lastRequest?.task ??
			prevCleared?.task ??
			null;
		if (deleted && !closed) {
			file.windows.push({
				name,
				scope,
				provider,
				savedAt: nowIso,
				clearedAt: nowIso,
				policy,
				task,
				savedBy,
				clearReason: reason,
			});
		}
		file.cleared[key] = {
			name,
			scope,
			provider,
			clearedAt: nowIso,
			clearReason: reason,
			policy,
			savedBy,
			purpose: lastRequest?.purpose ?? prevCleared?.purpose ?? "",
			instructions:
				lastRequest?.instructions ?? prevCleared?.instructions ?? "",
			task,
		};
		return true;
	}

	private async storeNames(
		provider: Provider,
		scope: Scope,
	): Promise<string[]> {
		const store = this.store(provider, scope);
		return provider === "system"
			? await reach(store, (each) => each.names())
			: await store.names().catch(() => []);
	}

	private store(_provider: Provider, scope: Scope): SecretStore {
		return this.stores[scope];
	}

	private async has(
		provider: Provider,
		scope: Scope,
		name: string,
	): Promise<boolean> {
		return (
			(await reach(this.store(provider, scope), (store) => store.get(name))) !==
			undefined
		);
	}

	private async read(): Promise<CredsFile> {
		return (await this.#record.read()) ?? FILE.parse({});
	}

	private async change(
		edit: (file: CredsFile) => void | Promise<void>,
	): Promise<void> {
		await this.#record.update(async (current) => {
			const file = current ?? FILE.parse({});
			await edit(file);
			return file;
		});
	}
}

function matchingWindows(
	windows: readonly CredWindow[],
	provider: Provider,
	scope: Scope,
	name: string,
): CredWindow[] {
	return windows.filter(
		(each) =>
			each.provider === provider && each.scope === scope && each.name === name,
	);
}

function closeOpenWindows(
	file: CredsFile,
	provider: Provider,
	scope: Scope,
	name: string,
	clearedAt: string,
	clearReason: ClearReason,
): boolean {
	let closed = false;
	for (const each of file.windows) {
		if (
			each.provider === provider &&
			each.scope === scope &&
			each.name === name &&
			each.clearedAt === null
		) {
			each.clearedAt = clearedAt;
			each.clearReason = clearReason;
			closed = true;
		}
	}
	return closed;
}

/** `name`, refused unless an environment variable could have it. */
function usable(name: string): void {
	try {
		credentialName(name);
	} catch (error) {
		fail("usage", (error as Error).message, { name });
	}
}

/**
 * What `use` does with `store`, or a refusal saying the system keeps no
 * secrets, as on a headless Linux with no secret service running.
 */
async function reach<T>(
	store: SecretStore,
	use: (store: SecretStore) => Promise<T>,
): Promise<T> {
	try {
		return await use(store);
	} catch (error) {
		fail("no_secret_store", cannotReach(store, error), {});
	}
}
