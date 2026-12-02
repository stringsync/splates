import { MemoryLock } from "core/system";

/** A lock that records each hold it is renewed for. */
export class RenewedLock extends MemoryLock {
	readonly renewals: (number | undefined)[] = [];

	renew(holdMs?: number): void {
		this.renewals.push(holdMs);
	}
}
