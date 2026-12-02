// Run by the new ship's `prepare`, from the mirror's root: stamps the skill's
// frontmatter `version:` at the release's version, `SHIP_VERSION`, so a
// project's copy, installed from the release's tag, says which release it is.

import { stampSkill } from "core/skills";
import { NodeFs } from "core/system";

const version = process.env.SHIP_VERSION;
if (!version) {
	throw new Error("SHIP_VERSION is not set: the ship's prepare sets it");
}
const path = "skills/splates/SKILL.md";
const fs = new NodeFs();
await fs.write(path, stampSkill(await fs.read(path), version));
console.log(`${path} stamped ${version}`);
