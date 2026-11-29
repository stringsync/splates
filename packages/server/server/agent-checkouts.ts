import type { Resource } from "core/disposable";
import type { Eventful } from "core/events";
import type { ConversationsEvents } from "../conversations";
import type { AutomationCheckouts } from "./automation-checkouts";

/** The conversations an agent automation's checkout lives as long as. */
export interface CheckoutConversations
	extends Eventful<Pick<ConversationsEvents, "changed" | "removed">> {
	/** Whether conversation `id` is still here and not archived. */
	live(id: string): Promise<boolean>;
}

/**
 * Agent automations' checkouts, each named for its conversation and kept
 * only while that conversation is live: `start` sweeps those of
 * conversations archived or gone, as a crash or restart leaves them, and
 * each is removed as its conversation is archived or removed.
 */
export class AgentCheckouts implements Resource {
	readonly #checkouts: AutomationCheckouts;
	readonly #conversations: CheckoutConversations;
	readonly #onError: (error: unknown) => void;
	/** The checkouts kept for live conversations, by conversation id. */
	readonly #kept = new Set<string>();
	readonly #off: (() => void)[] = [];

	constructor(
		checkouts: AutomationCheckouts,
		conversations: CheckoutConversations,
		onError: (error: unknown) => void,
	) {
		this.#checkouts = checkouts;
		this.#conversations = conversations;
		this.#onError = onError;
	}

	/** Sweeps what is no longer live, then follows the conversations. */
	async start(): Promise<void> {
		const live = (id: string) => this.#conversations.live(id);
		await this.#checkouts.sweep(live).catch(this.#onError);
		for (const id of await this.#checkouts.names().catch(() => [])) {
			this.#kept.add(id);
		}
		this.#off.push(
			this.#conversations.events.on("changed", (id) => this.#drop(id, false)),
			this.#conversations.events.on("removed", (id) => this.#drop(id, true)),
		);
	}

	/** A new readied checkout for conversation `id`, kept while it is live. */
	async ready(id: string): Promise<string> {
		const path = await this.#checkouts.ready(id);
		this.#kept.add(id);
		return path;
	}

	readonly #removing = new Set<Promise<void>>();

	/** Settles once each removal under way is done. */
	async idle(): Promise<void> {
		await Promise.all(this.#removing);
	}

	#drop(id: string, gone: boolean): void {
		if (!this.#kept.has(id)) {
			return;
		}
		const work = (async () => {
			if (gone || !(await this.#conversations.live(id))) {
				if (this.#kept.delete(id)) {
					await this.#checkouts.release(id);
				}
			}
		})()
			.catch(this.#onError)
			.finally(() => this.#removing.delete(work));
		this.#removing.add(work);
	}

	dispose(): void {
		for (const off of this.#off.splice(0)) {
			off();
		}
	}
}
