import type { RmOptions } from "core/system";
import { FakeFs } from "core/system/testing";

/** A `FakeFs` whose `rm` fails with `EACCES` a fixed number of times before succeeding. */
export class BusyRmFs extends FakeFs {
	rmCalls = 0;

	constructor(private remainingFailures: number) {
		super();
	}

	override async rm(path: string, opts?: RmOptions): Promise<void> {
		this.rmCalls++;
		if (this.remainingFailures > 0) {
			this.remainingFailures--;
			const error = Object.assign(new Error("EACCES: permission denied"), {
				code: "EACCES",
			});
			throw error;
		}
		await super.rm(path, opts);
	}
}
