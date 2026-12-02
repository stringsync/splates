import { NodePs, type StartOptions } from "core/system";

/** Real processes unless a test needs a synchronous start failure. */
export class StartFailingPs extends NodePs {
	startFailure: Error | null = null;

	override start(argv: string[], opts?: StartOptions) {
		if (this.startFailure) {
			throw this.startFailure;
		}
		return super.start(argv, opts);
	}
}
