import { createContext, useContext } from "react";
import type { Category } from "./settings";

/** Opens Settings, optionally jumping directly to a specific category (such as `"Agents"`). */
export const OpenSettingsContext = createContext<
	((category?: Category) => void) | null
>(null);

/** Returns a callback that opens Settings (optionally to `category`), or null outside the app shell. */
export function useOpenSettings(): ((category?: Category) => void) | null {
	return useContext(OpenSettingsContext);
}
