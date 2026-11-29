import type { TaskRecord } from "../board";
import type { QueueAdmission } from "./runner";

/** The reason `FakeAdmission` holds with, and since when. */
export const GOVERNED =
	"waits on the governor: CPU 90% is above the 85% target";
export const GOVERNED_SINCE = 1_800_000_000_000;

/** A gate that holds every queued task but those the test admits. */
export class FakeAdmission implements QueueAdmission {
	governing = (): boolean => true;
	readonly admitted = new Set<number>();
	readonly taken: number[] = [];
	readonly withdrawn: number[] = [];

	ask(queued: TaskRecord, take: boolean) {
		if (!this.governing() || this.admitted.has(queued.id)) {
			if (take && this.admitted.delete(queued.id)) {
				this.taken.push(queued.id);
			}
			return { admitted: true as const };
		}
		return {
			admitted: false as const,
			reason: GOVERNED,
			since: GOVERNED_SINCE,
		};
	}

	withdraw(id: number): void {
		this.withdrawn.push(id);
	}
}
