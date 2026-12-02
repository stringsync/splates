#!/usr/bin/env bun
import { assets } from "@splates/server/server";
import { NodeFs, NodePs } from "core/system";
import { handOffDev } from "./handoff";
import { projectArgs, splates } from "./splates";

const ps = new NodePs();
const { project, argv } = projectArgs(ps.args);
const handedOff = await handOffDev(argv, ps.cwd());
if (handedOff !== null) {
	process.exit(handedOff);
}
await splates.run({ fs: new NodeFs(), ps, assets, project }, argv);
