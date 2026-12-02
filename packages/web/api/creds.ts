import type {
	ClearedCred,
	CredPolicy,
	CredWindow,
	KeptCred,
	Provider,
	Scope,
} from "@splates/server/creds";
import { ApiError, answered, scoped, send, sendJson } from "./api-error";

/** What the project's store and the device's keep, what was cleared, and what each store is called. */
export interface KeptCreds {
	kept: KeptCred[];
	cleared: ClearedCred[];
	/** Who can keep a cred here, the system's first. */
	providers: Provider[];
	labels: Record<Provider, Record<Scope, string>>;
}

/** The creds kept and cleared for this project and this device; never a value. */
export async function keptCreds(): Promise<KeptCreds> {
	const response = await answered(scoped("/api/creds"));
	const body = (await response.json().catch(() => ({}))) as KeptCreds & {
		reason?: string;
		message?: string;
	};
	if (!response.ok) {
		throw new ApiError(
			body.reason ?? "error",
			body.message ?? `/api/creds: ${response.status}`,
		);
	}
	return {
		...body,
		cleared: body.cleared ?? [],
	};
}

/**
 * Keeps `value` as `name`: in the scope and provider its open request asked
 * for, else in `scope` and `provider`. The value goes to the store and never comes back.
 */
export async function saveCred(
	name: string,
	value: string,
	scope?: Scope,
	provider?: Provider,
	policy?: CredPolicy,
): Promise<void> {
	await sendJson(`/api/creds/${encodeURIComponent(name)}`, "PUT", {
		value,
		scope,
		provider,
		...(policy === undefined ? {} : { policy }),
	});
}

/** Wipes `name`'s secret from the store while keeping its entry and instructions in Cleared. */
export async function clearCred(
	name: string,
	scope: Scope,
	provider: Provider = "system",
): Promise<void> {
	await sendJson(`/api/creds/${encodeURIComponent(name)}/clear`, "POST", {
		scope,
		provider,
	});
}

/** Updates the expiry policy of `name` in `provider`'s `scope` store. */
export async function setCredPolicy(
	name: string,
	scope: Scope,
	provider: Provider = "system",
	policy: CredPolicy,
): Promise<void> {
	await sendJson(`/api/creds/${encodeURIComponent(name)}/policy`, "PATCH", {
		scope,
		provider,
		policy,
	});
}

/** Returns the append-only live-window diagnostic trail for `name`, newest first. */
export async function credHistory(
	name: string,
	filter?: { scope?: Scope; provider?: Provider },
): Promise<CredWindow[]> {
	const params = new URLSearchParams();
	if (filter?.scope !== undefined) {
		params.set("scope", filter.scope);
	}
	if (filter?.provider !== undefined) {
		params.set("provider", filter.provider);
	}
	const query = params.toString();
	const path = `/api/creds/${encodeURIComponent(name)}/history${query === "" ? "" : `?${query}`}`;
	const response = await answered(scoped(path));
	const body = (await response.json().catch(() => ({}))) as {
		windows?: CredWindow[];
		reason?: string;
		message?: string;
	};
	if (!response.ok) {
		throw new ApiError(
			body.reason ?? "error",
			body.message ?? `${path}: ${response.status}`,
		);
	}
	return body.windows ?? [];
}

export async function removeCred(
	name: string,
	scope: Scope,
	provider: Provider = "system",
): Promise<void> {
	await send(
		`/api/creds/${encodeURIComponent(name)}?${new URLSearchParams({ scope, provider })}`,
		{ method: "DELETE" },
	);
}

/** Turns down the open request for `name`, so the agent waiting on it stops. */
export async function dismissCred(name: string): Promise<void> {
	await send(`/api/creds/${encodeURIComponent(name)}/dismiss`, {});
}
