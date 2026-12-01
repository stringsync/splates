export type {
	Config,
	ConfigFile,
	ProjectConfig,
	RecConfig,
	RecLogSource,
} from "./config";
export { defineConfig } from "./config";
export { splatesHome } from "./home";
export {
	LEGACY,
	LEGACY_DIR,
	LEGACY_PLAN_FILE,
	legacyWarnings,
	movedPath,
	moveLegacyDir,
	movePlan,
	removeLegacySkill,
	renamed,
	renameLegacyFiles,
	unmigrated,
} from "./legacy-names";
export { systemPs } from "./legacy-ps";
export {
	ARTIFACT_LIMITS,
	CONFIG_FILE,
	ConfigFiles,
	loadConfig,
	PREMERGE_TIMEOUT_MS,
} from "./load";
export { recLogSources } from "./rec-logs";
export type { PathScope, ShipSettings } from "./scopes";
export { pickScope, Scopes, shipSettings } from "./scopes";
export { typedConfig } from "./source";
