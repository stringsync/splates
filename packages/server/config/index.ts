export type { Config, ConfigFile, RecConfig, RecLogSource } from "./config";
export { defineConfig } from "./config";
export {
	ARTIFACT_LIMITS,
	CONFIG_FILE,
	ConfigFiles,
	loadConfig,
} from "./config-files";
export { splatesHome } from "./home";
export { isOverlapIgnored } from "./overlap-ignore";
export { recLogSources } from "./rec-logs";
export { pickScope, Scopes } from "./scopes";
export { typedConfig } from "./source";
