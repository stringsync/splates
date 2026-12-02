import { fail } from "../exit";
import { durationMs } from "../signals";
import { CRED_POLICY, type CredPolicy, DEFAULT_POLICY } from "./requests";
import { PROVIDERS, type Provider, SCOPES, type Scope } from "./stores";

/** Where `savedBy`, `policies`, and `cleared` key a cred; system creds keep their old keys. */
export function credKey(
	provider: Provider,
	scope: Scope,
	name: string,
): string {
	return provider === "system"
		? `${scope}:${name}`
		: `${provider}:${scope}:${name}`;
}

/** Splits a key produced by `credKey` back into `{ provider, scope, name }`. */
export function parseCredKey(
	key: string,
): { provider: Provider; scope: Scope; name: string } | null {
	const parts = key.split(":");
	if (parts.length === 2) {
		const [scope, name] = parts;
		if (SCOPES.includes(scope as Scope) && name) {
			return { provider: "system", scope: scope as Scope, name };
		}
		return null;
	}
	if (parts.length === 3) {
		const [provider, scope, name] = parts;
		if (
			PROVIDERS.includes(provider as Provider) &&
			SCOPES.includes(scope as Scope) &&
			name
		) {
			return {
				provider: provider as Provider,
				scope: scope as Scope,
				name,
			};
		}
	}
	return null;
}

/** Computes `expiresAt` on a TTL policy when missing or when `refresh` is set. */
export function normalizePolicy(
	policy: CredPolicy,
	now: Date,
	refresh = false,
): CredPolicy {
	if (policy.kind !== "ttl") {
		return policy;
	}
	const expiresAt =
		refresh || policy.expiresAt === null
			? new Date(now.getTime() + policy.ttlMs).toISOString()
			: policy.expiresAt;
	return { kind: "ttl", ttlMs: policy.ttlMs, expiresAt };
}

/** Parses an API policy payload (accepts `ttlMs` or human `ttl` like `"1h"`). */
export function parsePolicyInput(input: unknown): CredPolicy {
	if (input === undefined || input === null) {
		return DEFAULT_POLICY;
	}
	if (typeof input === "object" && "kind" in input) {
		const record = input as Record<string, unknown>;
		if (
			record.kind === "ttl" &&
			typeof record.ttl === "string" &&
			record.ttlMs === undefined
		) {
			const ttlMs = parseTtlDuration(record.ttl);
			return {
				kind: "ttl",
				ttlMs,
				expiresAt:
					typeof record.expiresAt === "string" ? record.expiresAt : null,
			};
		}
	}
	const parsed = CRED_POLICY.safeParse(input);
	if (!parsed.success) {
		fail("usage", `invalid cred policy: ${parsed.error.message}`, {});
	}
	return parsed.data;
}

/** Parses a positive TTL duration string (`30m`, `1h`, `24h`, `7d`) into milliseconds. */
export function parseTtlDuration(text: string): number {
	const trimmed = text.trim();
	if (!/^\d+\s*[smhd]$/.test(trimmed)) {
		fail(
			"usage",
			`'${text}' is not a valid TTL duration: use a positive duration such as 30m, 1h, 24h, or 7d`,
			{ ttl: text },
		);
	}
	const ms = durationMs(trimmed);
	if (!Number.isFinite(ms) || ms <= 0) {
		fail("usage", `TTL duration must be greater than zero: not '${text}'`, {
			ttl: text,
		});
	}
	return ms;
}
