/**
 * The conversation values a browser bundle can take: import them from
 * `@stringsync/splates/conversations/browser` in the page, and types from
 * `@stringsync/splates/conversations`.
 */

// The index brings in the server, agent processes and `bun:` modules with it,
// so these are re-exported from the files that bring in none.

export type { ConversationDelta } from "./conversation-updates";
export { ConversationUpdates } from "./conversation-updates";
export { afterDecision } from "./decision";
export { eventWaitOf } from "./event-wait";
export { paused, textOf } from "./messages";
export { namedForTask, nameOf, openingOf, realName } from "./name";
export { conversationReference } from "./reference";
export { snippetOf, wordsOf } from "./search";
export {
	awaited,
	FROM_HEADER,
	IDLE_STOP,
	leftRunning,
	listed,
	SERVER_TOLD,
	switched,
} from "./state";
