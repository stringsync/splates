import type { AsyncResource } from "core/disposable";
import { messageOf } from "core/error";
import type { Logger } from "core/log";
import type { Ps } from "core/system";
import { type AccessConfig, accessConfig } from "./access";
import { CloudflaredTunnelProvider } from "./cloudflared-tunnel-provider";
import type { SavedTunnel } from "./saved-tunnel";
import type { TunnelConfig } from "./tunnel";

/** The tunnel a bare `splates server` serves through: the one saved, and its run. */
export class ServerTunnel {
	readonly #ps: Ps;
	readonly #log: Logger;

	constructor({ ps, log }: { ps: Ps; log: Logger }) {
		this.#ps = ps;
		this.#log = log;
	}

	/**
	 * The tunnel `splates tunnel setup` saved, and the Access application in front
	 * of it, which a bare `splates server` runs; null when none was saved. One whose
	 * token the secret store cannot give is logged and left off, never fatal: the
	 * page still answers on this machine.
	 */
	async saved(
		saved: SavedTunnel,
	): Promise<{ access: AccessConfig; tunnel: TunnelConfig } | null> {
		try {
			const record = await saved.read();
			if (record === null) {
				return null;
			}
			const token = await saved.token();
			if (token === undefined) {
				throw new Error(
					"its token is gone from the system's secret store: run `splates tunnel setup` again",
				);
			}
			const access = accessConfig(record.team, record.aud);
			if (access === null) {
				throw new Error(`${saved.key} names no Access application`);
			}
			return {
				access,
				tunnel: {
					host: record.host,
					provider: new CloudflaredTunnelProvider(this.#ps, null, token),
				},
			};
		} catch (error) {
			this.#log.error(`the saved tunnel is not served: ${messageOf(error)}`);
			return null;
		}
	}

	/**
	 * Starts `tunnel` carrying its host to `url`, once the page listens. A provider
	 * that is not ready, or that cannot start, is logged and skipped, never fatal:
	 * the page still answers on this machine. The run is what to dispose of with
	 * the server, or null when there is none.
	 */
	async start(
		tunnel: TunnelConfig,
		url: string,
	): Promise<AsyncResource | null> {
		try {
			await tunnel.provider.ready();
			return tunnel.provider.run({ host: tunnel.host, url, log: this.#log });
		} catch (error) {
			this.#log.error(`${tunnel.host} is not served: ${messageOf(error)}`);
			return null;
		}
	}
}
