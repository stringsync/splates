import { createContext, useContext } from "react";

/** Facts about the splates server host serving this page. */
export interface ServerHostInfo {
	/** Whether this page reached the server over a local loopback host (`localhost` / `127.0.0.1` / `[::1]`). */
	local: boolean;
	/** The server's OS platform (`darwin`, `win32`, `linux`, ...). */
	platform: string;
}

/**
 * Provides local-host and OS-platform facts from the server snapshot so
 * local-only file actions (like Reveal in Finder) stay hidden on remote
 * tunnels and pick the right OS label.
 */
export const ServerHost = createContext<ServerHostInfo>({
	local: false,
	platform: "darwin",
});

/** Reads the server host info for the current page. */
export function useServerHost(): ServerHostInfo {
	return useContext(ServerHost);
}

/** OS-aware label for revealing a local file in the system file manager. */
export function revealLabel(platform: string): string {
	if (platform === "darwin") {
		return "Reveal in Finder";
	}
	if (platform === "win32") {
		return "Show in Explorer";
	}
	return "Show in Files";
}

/** Extracts the served local file path from a `/api/file?path=...` URL, or null for any other URL. */
export function filePathOf(url: string): string | null {
	const [base = "", query = ""] = url.split("?");
	if (!base.endsWith("/api/file")) {
		return null;
	}
	const path = new URLSearchParams(query).get("path");
	return path !== null && path !== "" ? path : null;
}
