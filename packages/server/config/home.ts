import { homedir } from "node:os";
import type { Ps } from "core/system";
import { LEGACY_DIR, unmigrated } from "./legacy-names";

/** Where the user's splates files live: `~/.splates`, or `SPLATES_HOME`, as the tests set. */
export function splatesHome(ps: Ps): string {
	const home = ps.env("HOME") ?? homedir();
	return (
		ps.env("SPLATES_HOME") ??
		unmigrated(`${home}/.splates`, `${home}/.${LEGACY_DIR}`)
	);
}
