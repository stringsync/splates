import { z } from "zod";
import { PROVIDERS, type Provider, SCOPES, type Scope } from "./stores";

/** Why a cred's live secret value left the local secret store. */
const CLEAR_REASONS = [
	"ttl",
	"task_merged",
	"task_removed",
	"manual",
	"startup_sweep",
	"removed",
	"replaced",
] as const;

export type ClearReason = (typeof CLEAR_REASONS)[number];

/** How long a cred's value stays in the local secret store before being cleared. */
export const CRED_POLICY = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("keep") }),
	z.object({
		kind: z.literal("ttl"),
		/** Duration in milliseconds before the value expires. */
		ttlMs: z.number().positive(),
		/** ISO timestamp when the current value expires, or null before save. */
		expiresAt: z.string().nullable().default(null),
	}),
	z.object({
		kind: z.literal("task"),
		/** Task slug whose merge or removal clears the value. */
		task: z.string().min(1),
	}),
]);

export type CredPolicy = z.infer<typeof CRED_POLICY>;

export const DEFAULT_POLICY: CredPolicy = { kind: "keep" };

/** One append-only live window for a cred; never holds any secret value. */
const CRED_WINDOW = z.object({
	name: z.string(),
	scope: z.enum(SCOPES),
	provider: z.enum(PROVIDERS).default("system"),
	savedAt: z.string(),
	clearedAt: z.string().nullable().default(null),
	policy: CRED_POLICY.default(DEFAULT_POLICY),
	task: z.string().nullable().default(null),
	savedBy: z.string().nullable().default(null),
	clearReason: z.enum(CLEAR_REASONS).nullable().default(null),
});

export type CredWindow = z.infer<typeof CRED_WINDOW>;

/** A cleared cred still shown on the Creds page, keeping its recipe and history. */
const CLEARED_RECORD = z.object({
	name: z.string(),
	scope: z.enum(SCOPES),
	provider: z.enum(PROVIDERS).default("system"),
	clearedAt: z.string(),
	clearReason: z.enum(CLEAR_REASONS),
	policy: CRED_POLICY.default(DEFAULT_POLICY),
	savedBy: z.string().nullable().default(null),
	purpose: z.string().default(""),
	instructions: z.string().default(""),
	task: z.string().nullable().default(null),
});

const REQUEST = z.object({
	name: z.string(),
	scope: z.enum(SCOPES),
	/** Who keeps it once saved; the system's in a record from before providers. */
	provider: z.enum(PROVIDERS).default("system"),
	/** Why it is needed and what for; empty in a record from before requests said. */
	purpose: z.string().default(""),
	/** How to get it, as markdown, from the agent that asked. */
	instructions: z.string(),
	/** The task that asked, or null for an agent in none. */
	task: z.string().nullable(),
	/** Open until a person saves a value for it or dismisses it. */
	status: z.enum(["open", "saved", "dismissed"]),
	requestedAt: z.string(),
	/** Requested expiry policy; defaults to persistent keep for older records. */
	policy: CRED_POLICY.default(DEFAULT_POLICY),
});

/** A cred an agent asked a person for, with what for and how to get it. */
export type CredRequest = z.infer<typeof REQUEST>;

export const FILE = z.object({
	/** One per name, the latest, so a card in a thread follows what became of it. */
	requests: z.array(REQUEST).default([]),
	/** What saved each cred a tool saved itself, by `<scope>:<name>`. */
	savedBy: z.record(z.string(), z.string()).default({}),
	/** Expiry policy per cred, by `<scope>:<name>` (or `<provider>:<scope>:<name>`). */
	policies: z.record(z.string(), CRED_POLICY).default({}),
	/** Cleared entries kept visible on the Creds page, by `<scope>:<name>`. */
	cleared: z.record(z.string(), CLEARED_RECORD).default({}),
	/** Append-only live-window diagnostic trail; never holds any secret value. */
	windows: z.array(CRED_WINDOW).default([]),
});

export type CredsFile = z.infer<typeof FILE>;

/** Saved instructions for re-entering a cred, or null for hand-added creds. */
interface CredRecipe {
	purpose: string;
	instructions: string;
	task: string | null;
}

/** A cred a store keeps, by name; never its value. */
export interface KeptCred {
	name: string;
	scope: Scope;
	provider: Provider;
	/** The tool that saved it, when one said so; null when a person did. */
	savedBy: string | null;
	/** Expiry policy for this cred; persistent keep by default. */
	policy: CredPolicy;
	/** ISO timestamp when the active live window began, or null if untracked. */
	aliveSince: string | null;
	/** Total recorded live windows for this cred (including the active one). */
	historyCount: number;
}

/** A cred whose secret value was cleared from the store while keeping its entry. */
export interface ClearedCred {
	name: string;
	scope: Scope;
	provider: Provider;
	savedBy: string | null;
	policy: CredPolicy;
	/** Most recent live window for this cred, if any. */
	lastWindow: CredWindow | null;
	/** Total recorded live windows for this cred. */
	historyCount: number;
	/** Saved instructions from the latest request, or null if hand-added. */
	recipe: CredRecipe | null;
}

/** One cred cleared by the expiry reaper. */
export interface ReapedCred {
	name: string;
	scope: Scope;
	provider: Provider;
	reason: ClearReason;
}
