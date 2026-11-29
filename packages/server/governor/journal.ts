import { z } from "zod";

/** Where the priority journal is kept in machine storage. */
export const PRIORITY_JOURNAL = "governor-priority.json";

const Entry = z.object({
	pid: z.number(),
	start: z.number(),
	/** The workload it was lowered for, by id. */
	workload: z.string(),
	/** The platform whose actuator lowered it. */
	platform: z.string(),
	token: z.record(
		z.string(),
		z.union([z.number(), z.string(), z.boolean(), z.null()]),
	),
	/** When it was lowered, in ms since the epoch. */
	at: z.number(),
});

/** One process the governor lowered, kept until it is put back or gone. */
export type JournalEntry = z.infer<typeof Entry>;

export const PriorityJournal = z.object({ lowered: z.array(Entry) });

/** Every process the governor has lowered and not yet put back. */
export type PriorityJournal = z.infer<typeof PriorityJournal>;
