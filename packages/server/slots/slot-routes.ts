import { fail } from "../exit";
import { body } from "../server/shared";
import type { AgentSlots } from "./agent-slots";

/** The agent slot API: read the slots, set the base limit, boost, revert, dismiss the nudge. */
export class SlotRoutes {
	constructor(private readonly slots: AgentSlots) {}

	readonly read = async (): Promise<Response> =>
		Response.json(this.slots.snapshot());

	readonly setBase = async (request: Request): Promise<Response> => {
		const { baseLimit } = await body(request);
		if (
			typeof baseLimit !== "number" ||
			!Number.isInteger(baseLimit) ||
			baseLimit < 1
		) {
			fail("usage", "baseLimit is a whole number from 1", { baseLimit });
		}
		await this.slots.setBase(baseLimit);
		return this.read();
	};

	readonly boost = async (): Promise<Response> => {
		this.slots.raise();
		return this.read();
	};

	readonly revert = async (): Promise<Response> => {
		this.slots.revert();
		return this.read();
	};

	readonly dismiss = async (): Promise<Response> => {
		this.slots.dismiss();
		return this.read();
	};
}
