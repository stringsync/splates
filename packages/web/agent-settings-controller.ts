import {
	AGENT_QUEUE_CAP_PRESETS,
	type AgentQueueSettings,
	DEFAULT_AGENT_QUEUE_SETTINGS,
} from "@splates/server/queue/browser";
import type { Resource } from "core/disposable";
import { Dispatcher, type Eventful } from "core/events";
import { Duration, SystemTimer, type Timer } from "core/time";
import { readAgentSettings, saveAgentSettings } from "./api";
import { refusalOf } from "./refusal";

export type AgentSettingsEvents = { changed: undefined };

const REFUSAL_SHOWN = Duration.secs(4);
const DEFAULT_TIMER = new SystemTimer();

/**
 * Loads and saves per-project agent auto-queue settings, keeping optimistic
 * updates, rollback on failure, and the custom cap field in step.
 */
export class AgentSettingsController
	implements Eventful<AgentSettingsEvents>, Resource
{
	private readonly dispatcher = new Dispatcher<AgentSettingsEvents>();
	readonly events = this.dispatcher.events;

	value: AgentQueueSettings = DEFAULT_AGENT_QUEUE_SETTINGS;
	loaded = false;
	customOpen = false;
	customText = String(DEFAULT_AGENT_QUEUE_SETTINGS.perConversationCap);
	refusal: string | undefined = undefined;

	private disposed = false;
	private refusalTimer: Resource | undefined = undefined;

	constructor(private readonly timer: Timer = DEFAULT_TIMER) {}

	/** Reads the project's current agent settings from the server. */
	async load(): Promise<void> {
		try {
			const next = await readAgentSettings();
			if (this.disposed) {
				return;
			}
			this.value = next;
			this.customText = String(next.perConversationCap);
			this.customOpen = !(
				AGENT_QUEUE_CAP_PRESETS as readonly number[]
			).includes(next.perConversationCap);
			this.loaded = true;
			this.dispatcher.dispatch("changed");
		} catch (error: unknown) {
			if (this.disposed) {
				return;
			}
			this.loaded = true;
			this.fail("Could not load agent settings", error);
		}
	}

	/** Optimistically applies `patch`, rolling back and surfacing a refusal if saving fails. */
	async update(patch: Partial<AgentQueueSettings>): Promise<void> {
		const previous = this.value;
		this.value = { ...this.value, ...patch };
		this.dispatcher.dispatch("changed");
		try {
			const saved = await saveAgentSettings(patch);
			if (this.disposed) {
				return;
			}
			this.value = saved;
			this.customText = String(saved.perConversationCap);
			this.dispatcher.dispatch("changed");
		} catch (error: unknown) {
			if (this.disposed) {
				return;
			}
			this.value = previous;
			this.fail("Not saved", error);
		}
	}

	/** Picks a preset per-conversation cap and closes the custom field. */
	selectPreset(preset: number): void {
		this.customOpen = false;
		void this.update({ perConversationCap: preset });
	}

	/** Opens the custom per-conversation cap input seeded with the current cap. */
	openCustom(): void {
		this.customOpen = true;
		this.customText = String(this.value.perConversationCap);
		this.dispatcher.dispatch("changed");
	}

	/** Updates the custom cap text and saves whenever it is a positive integer. */
	setCustomText(raw: string): void {
		this.customText = raw;
		this.dispatcher.dispatch("changed");
		const next = Number(raw);
		if (raw !== "" && Number.isInteger(next) && next >= 1) {
			void this.update({ perConversationCap: next });
		}
	}

	/** Restores the custom input text to the last saved cap on blur. */
	resetCustomText(): void {
		this.customText = String(this.value.perConversationCap);
		this.dispatcher.dispatch("changed");
	}

	dispose(): void {
		this.disposed = true;
		this.refusalTimer?.dispose();
		this.refusalTimer = undefined;
	}

	private fail(title: string, error: unknown): void {
		this.refusalTimer?.dispose();
		this.refusal = refusalOf(title, error);
		this.dispatcher.dispatch("changed");
		this.refusalTimer = this.timer.setTimeout(() => {
			if (this.disposed) {
				return;
			}
			this.refusal = undefined;
			this.refusalTimer = undefined;
			this.dispatcher.dispatch("changed");
		}, REFUSAL_SHOWN);
	}
}
