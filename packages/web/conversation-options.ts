import type { ConversationState } from "@splates/server/conversations";
import type { IdProvider } from "core/id";
import type { AgentChoice } from "./agent-choice";
import type { ConversationCache } from "./conversation-cache";
import type { PageCopy } from "./page-copy";

/** What the page keeps of a listing, to draw from at once when opened again. */
export interface Listing {
	agents: AgentChoice[];
	conversations: ConversationState[];
}

/** Where a `ConversationFeed` keeps its listing, and which project it reads. */
export interface ConversationFeedOptions {
	copy?: PageCopy<Listing> | null;
	project?: string | null;
	/** What names each conversation the page starts. */
	conversationIds?: IdProvider;
	/** Shared bounded cache of full conversation states surviving project switches. */
	cache?: ConversationCache;
	/** Resolves the canonical project scope key for `cache` (e.g. focused project slug). */
	scope?: () => string;
}
