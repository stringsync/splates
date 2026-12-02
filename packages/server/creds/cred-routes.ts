import { fail } from "../exit";
import type { Project, ProjectWatch } from "../server/shared";
import { body } from "../server/shared";
import { parsePolicyInput } from "./policy";
import { PROVIDERS, type Provider, SCOPES, type Scope } from "./stores";

/** The routes behind the Creds page. A value only comes in: none answers with one. */
export class CredRoutes {
	readonly #project: Project;
	readonly #watch: ProjectWatch;

	readonly #raise: (name: string, payload: unknown) => Promise<void>;

	// `raise` announces cred.saved/<NAME>, cred.dismissed/<NAME>, or
	// cred.cleared/<NAME> with name, scope, and reason, never the value.
	constructor(
		project: Project,
		watch: ProjectWatch,
		raise: (name: string, payload: unknown) => Promise<void> = async () => {},
	) {
		this.#project = project;
		this.#watch = watch;
		this.#raise = raise;
	}

	/** What each store keeps and what has been cleared, by name, and what the stores are called. */
	readonly listCreds = async (): Promise<Response> => {
		const { creds } = this.#project;
		return Response.json({
			kept: await creds.kept(),
			cleared: await creds.cleared(),
			providers: creds.providers,
			labels: Object.fromEntries(
				creds.providers.map((provider) => [
					provider,
					Object.fromEntries(
						SCOPES.map((scope) => [scope, creds.label(scope, provider)]),
					),
				]),
			),
		});
	};

	// Fills its request when one is open, in the scope it asked for.
	readonly saveCred = async (request: Request): Promise<Response> => {
		const name = nameIn(request);
		const { value, scope, provider, policy } = await body(request);
		if (typeof value !== "string") {
			fail("usage", `no value given for ${name}: nothing saved`, { name });
		}
		const resolvedPolicy =
			policy === undefined ? undefined : parsePolicyInput(policy);
		const kept = await this.#project.journal.record("creds save", null, () =>
			this.#project.creds.save(name, value, {
				scope: scope === undefined ? undefined : scopeIn(scope),
				provider: provider === undefined ? undefined : providerIn(provider),
				policy: resolvedPolicy,
			}),
		);
		this.#watch.tick();
		await this.#raise(`cred.saved/${name}`, { name, scope: kept });
		return Response.json({ name, scope: kept });
	};

	/** Permanently removes a cred from the store and Cleared list while keeping its audit history. */
	readonly removeCred = async (request: Request): Promise<Response> => {
		const name = nameIn(request);
		const params = new URL(request.url).searchParams;
		const scope = scopeIn(params.get("scope"));
		const provider = providerIn(params.get("provider") ?? "system");
		const deleted = await this.#project.journal.record(
			"creds remove",
			null,
			() => this.#project.creds.deleteEntry(name, scope, provider),
		);
		this.#watch.tick();
		if (deleted) {
			await this.#raise(`cred.cleared/${name}`, {
				name,
				scope,
				reason: "removed",
			});
		}
		return Response.json({ name, scope, provider });
	};

	/** Wipes a cred's secret from the store while keeping its entry and instructions in Cleared. */
	readonly clearCred = async (request: Request): Promise<Response> => {
		const name = nameIn(request);
		const params = new URL(request.url).searchParams;
		const payload = await body(request);
		const scope = scopeIn(payload.scope ?? params.get("scope") ?? "project");
		const provider = providerIn(
			payload.provider ?? params.get("provider") ?? "system",
		);
		const cleared = await this.#project.journal.record(
			"creds clear",
			null,
			() => this.#project.creds.clear(name, scope, provider, "manual"),
			() => ({ name, scope, reason: "manual" }),
		);
		this.#watch.tick();
		if (cleared) {
			await this.#raise(`cred.cleared/${name}`, {
				name,
				scope,
				reason: "manual",
			});
		}
		return Response.json({ name, scope, provider, cleared });
	};

	/** Updates the expiry policy of a cred. */
	readonly setCredPolicy = async (request: Request): Promise<Response> => {
		const name = nameIn(request);
		const params = new URL(request.url).searchParams;
		const payload = await body(request);
		const scope = scopeIn(payload.scope ?? params.get("scope") ?? "project");
		const provider = providerIn(
			payload.provider ?? params.get("provider") ?? "system",
		);
		const policy = parsePolicyInput(payload.policy);
		const saved = await this.#project.journal.record(
			"creds policy",
			null,
			() => this.#project.creds.setPolicy(name, scope, provider, policy),
			(next) => ({ name, scope, kind: next.kind }),
		);
		this.#watch.tick();
		return Response.json({ name, scope, provider, policy: saved });
	};

	/** Returns the append-only live-window audit trail for `name`; never any secret value. */
	readonly credHistory = async (request: Request): Promise<Response> => {
		const name = nameIn(request);
		const params = new URL(request.url).searchParams;
		const rawScope = params.get("scope");
		const rawProvider = params.get("provider");
		const windows = await this.#project.creds.history(name, {
			scope: rawScope === null ? undefined : scopeIn(rawScope),
			provider: rawProvider === null ? undefined : providerIn(rawProvider),
		});
		return Response.json({ name, windows });
	};

	readonly dismissCred = async (request: Request): Promise<Response> => {
		const name = nameIn(request);
		await this.#project.journal.record("creds dismiss", null, () =>
			this.#project.creds.dismiss(name),
		);
		this.#watch.tick();
		await this.#raise(`cred.dismissed/${name}`, { name });
		return Response.json({ name });
	};
}

/** The cred `/api/creds/:name` names. */
function nameIn(request: Request): string {
	return decodeURIComponent(new URL(request.url).pathname.split("/")[3] ?? "");
}

function scopeIn(scope: unknown): Scope {
	if (!SCOPES.includes(scope as Scope)) {
		fail("usage", `scope is one of ${SCOPES.join(", ")}: not ${scope}`, {
			scope: String(scope),
		});
	}
	return scope as Scope;
}

function providerIn(provider: unknown): Provider {
	if (!PROVIDERS.includes(provider as Provider)) {
		fail(
			"usage",
			`provider is one of ${PROVIDERS.join(", ")}: not ${provider}`,
			{
				provider: String(provider),
			},
		);
	}
	return provider as Provider;
}
