import type { Ps } from "core/system";
import { fail } from "../exit";
import type { AccessConfig } from "./access";
import { CloudflaredTunnelProvider } from "./cloudflared-tunnel-provider";
import type { TunnelProvider } from "./provider";

/** The tunnel `splates server` runs to reach the page from elsewhere. */
export interface TunnelConfig {
	/** The public hostname the tunnel carries to the page. */
	host: string;
	provider: TunnelProvider;
}

/**
 * The tunnel `--tunnel` and `--tunnel-name` ask for, or null when no host is
 * given, run by `custom`, the provider `splates.config.ts` names, or else by
 * `cloudflared`. Refused without `access`, so a tunnel never exposes the page
 * to anyone Cloudflare Access has not let in.
 */
export function tunnelConfig(
	host: string,
	name: string,
	access: AccessConfig | null,
	custom: TunnelProvider | null,
	ps: Ps,
): TunnelConfig | null {
	host = host.trim().toLowerCase();
	name = name.trim();
	if (host === "") {
		if (name !== "") {
			fail("usage", "--tunnel-name needs --tunnel, the hostname it serves", {
				name,
			});
		}
		return null;
	}
	hostName(host);
	if (access === null) {
		fail(
			"usage",
			"--tunnel exposes this machine's page, so it needs Cloudflare Access in front: add --access-team and --access-aud",
			{ host },
		);
	}
	if (custom !== null && name !== "") {
		fail(
			"usage",
			"--tunnel-name names a cloudflared tunnel, but splates.config.ts gives its own tunnel provider",
			{ name },
		);
	}
	return {
		host,
		provider: custom ?? new CloudflaredTunnelProvider(ps, name || null),
	};
}

/** `host`, lowercased, refused unless it is a host name. */
export function hostName(host: string): string {
	host = host.trim().toLowerCase();
	if (!/^([a-z0-9-]+\.)+[a-z0-9-]+$/.test(host)) {
		fail(
			"usage",
			`invalid tunnel host '${host}': use a host name, as in splates.example.com`,
			{ host },
		);
	}
	return host;
}
