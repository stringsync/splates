import { SystemWallClock } from "core/time";
import type { AgentConnection } from "../agents";
import { fail } from "../exit";
import type { Pairing } from "./entry";
import type { ConversationHost } from "./host";
import { type Setting, switched } from "./state";

const wallClock = new SystemWallClock();

/**
 * Sets the conversation's setting `id` to `value`, one its agent offers, as
 * the person chose it or, `byAutopick`, as Autopick did.
 */
export async function choose(
	host: ConversationHost,
	connection: AgentConnection,
	id: string,
	value: string,
	byAutopick = false,
): Promise<void> {
	const setting = host.state.settings.find((each) => each.id === id);
	if (setting === undefined) {
		fail("usage", `conversation ${host.state.id} has no setting '${id}'`, {
			conversation: host.state.id,
		});
	}
	if (!setting.options.some((option) => option.value === value)) {
		fail(
			"usage",
			`'${value}' is not a ${setting.name.toLowerCase()} this agent offers`,
			{ conversation: host.state.id },
		);
	}
	const aspect = overridden(setting);
	if (aspect !== null && !byAutopick) {
		host.personChose = true;
	}
	if (host.state.assigned && aspect !== null && !byAutopick) {
		const from = pairingOf(host.state.settings);
		const named =
			setting.options.find((option) => option.value === value)?.name ?? value;
		host.log.write({
			kind: "override",
			setting: id,
			aspect,
			value,
			at: new Date(wallClock.now()).toISOString(),
			from,
			result: { ...from, [aspect]: named },
		});
	}
	// A model the person picks leaves Autopick on, moving only the effort
	// from then on. An effort they pick leaves it on too, standing for that
	// turn alone (`personChose`), then judged again from the next message.
	if (aspect === "model" && !byAutopick) {
		const { autoPick } = host.state;
		if (autoPick !== null && !autoPick.overridden && !autoPick.keepModel) {
			host.log.write({
				kind: "auto-pick-switch",
				on: true,
				keepModel: true as const,
				at: new Date(wallClock.now()).toISOString(),
			});
			host.set({ autoPick: switched(host.state, true, true) });
		}
	}
	const settings = await connection.choose(setting, value);
	host.log.write({ kind: "settings", settings });
	host.set({ settings });
}

/** The model and effort `settings` hold now, by their names. */
function pairingOf(settings: Setting[]): Pairing {
	const nameOf = (aspect: "model" | "effort"): string | null => {
		const setting = settings.find((each) => overridden(each) === aspect);
		return (
			setting?.options.find((option) => option.value === setting.current)
				?.name ?? null
		);
	};
	return { model: nameOf("model"), effort: nameOf("effort") };
}

/** Whether `setting` is the model or the effort, the two Autopick chooses. */
function overridden(setting: Setting): "model" | "effort" | null {
	if (setting.category === "model" || setting.id === "model") {
		return "model";
	}
	return setting.category === "thought_level" || setting.id === "effort"
		? "effort"
		: null;
}
