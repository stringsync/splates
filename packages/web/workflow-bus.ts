import type { WorkflowStreamEvent } from "@splates/server/workflows/browser";
import { Dispatcher } from "core/events";

/** What the project's `/events` SSE stream says about workflow runs and definitions. */
export type WorkflowBusEvents = {
	/** A workflow run, definition, or storage watch event occurred. */
	changed: WorkflowStreamEvent;
	/** The stream opened, `again` once it had before. */
	open: boolean;
};

/** Shared live event bus for workflow updates riding on the project's `/events` stream. */
export const WORKFLOW_BUS = new Dispatcher<WorkflowBusEvents>();
