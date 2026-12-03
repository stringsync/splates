import { z } from "zod";
import type { Document } from "../storage";
import { ComposeError } from "./compose-error";
import type { Listing, ShipCommands } from "./ship-commands";
import { ShipComposer } from "./ship-composer";
import {
	assembleSuggestedRelease,
	EMPTY_SUGGESTED_RELEASE,
	type SuggestedRelease,
} from "./suggested-release";
import { PICK } from "./wire";

const PICKS = z.object({ picks: z.array(PICK) });
const DISMISS_KEY = z.object({ key: z.string().min(1) });

/**
 * What the Ships page calls to plan a ship: `GET /api/ship/targets` lists
 * what the registered commands serve, `GET /api/ship/unshipped` counts what
 * each has waiting, `GET /api/ship/current` reads each one's current version,
 * `GET /api/ship/versions` the versions each may ship, `GET /api/ship/suggestions`
 * each target's suggested bump and release notes, `GET /api/ship/suggested-release`
 * the ready release bundle (and `POST /api/ship/suggested-release/dismiss` its
 * dismissal), and `POST /api/ship/plan` composes a pick of them.
 */
export class ShipPlanRoutes {
	readonly #commands: ShipCommands;
	readonly #composer: ShipComposer;
	readonly #dismissedDoc: Document<string> | null;
	#dismissedFallback: string | null = null;
	#last: Listing | null = null;
	#reading: Promise<Listing> | null = null;
	#suggestedReading: Promise<SuggestedRelease> | null = null;

	constructor(commands: ShipCommands, dismissed?: Document<string>) {
		this.#commands = commands;
		this.#composer = new ShipComposer(commands);
		this.#dismissedDoc = dismissed ?? null;
	}

	/**
	 * `GET /api/ship/targets`: every target each command serves, and the
	 * commands that failed. Send `?fresh=1` to wait for a fresh read; without
	 * it, the answer may be the last listing, marked `stale`.
	 */
	readonly shipTargets = async (request: Request): Promise<Response> => {
		const fresh = new URL(request.url).searchParams.get("fresh") === "1";
		const reading = this.#read();
		if (this.#last !== null && !fresh) {
			reading.catch(() => {});
			return Response.json({ ...this.#last, stale: true });
		}
		return Response.json(await reading);
	};

	#read(): Promise<Listing> {
		this.#reading ??= this.#commands
			.list()
			.then((listing) => {
				this.#last = listing;
				return listing;
			})
			.finally(() => {
				this.#reading = null;
			});
		return this.#reading;
	}

	/** Each target's unshipped commit count, by name, for those that count. */
	readonly shipUnshipped = async (): Promise<Response> =>
		Response.json(await this.#commands.unshipped());

	/** Each target's current version, by name, for those that can say. */
	readonly shipCurrent = async (): Promise<Response> =>
		Response.json(await this.#commands.current());

	/** Each target's shippable versions, newest first, for those that can say. */
	readonly shipVersions = async (): Promise<Response> =>
		Response.json(await this.#commands.shippable());

	/** Each target's suggested semantic bump and release-note preview, by name. */
	readonly shipSuggestions = async (): Promise<Response> =>
		Response.json(await this.#commands.suggestions());

	/**
	 * `GET /api/ship/suggested-release`: wave-ordered bundle of targets ready to
	 * release (expanding any unshipped upstream dependencies), its pending-entry
	 * fingerprint, and whether that fingerprint was dismissed.
	 */
	readonly shipSuggestedRelease = async (): Promise<Response> =>
		Response.json(await this.#readSuggestedRelease());

	/**
	 * `POST /api/ship/suggested-release/dismiss`: persists dismissal for the
	 * given pending-entry fingerprint until pending entries change.
	 */
	readonly shipSuggestedReleaseDismiss = async (
		request: Request,
	): Promise<Response> => {
		const body = DISMISS_KEY.safeParse(await request.json().catch(() => null));
		if (!body.success) {
			return Response.json({ error: "send { key }" }, { status: 400 });
		}
		if (this.#dismissedDoc !== null) {
			await this.#dismissedDoc.write(body.data.key);
		} else {
			this.#dismissedFallback = body.data.key;
		}
		return Response.json({});
	};

	#readSuggestedRelease(): Promise<SuggestedRelease> {
		this.#suggestedReading ??= this.#computeSuggestedRelease().finally(() => {
			this.#suggestedReading = null;
		});
		return this.#suggestedReading;
	}

	async #computeSuggestedRelease(): Promise<SuggestedRelease> {
		const suggestions = await this.#commands.suggestions();
		const hasReady = Object.values(suggestions).some(
			(suggestion) => suggestion.ready?.recommend === true,
		);
		if (!hasReady) {
			return EMPTY_SUGGESTED_RELEASE;
		}
		const [listing, unshipped, dismissedKey] = await Promise.all([
			this.#last !== null ? Promise.resolve(this.#last) : this.#read(),
			this.#commands.unshipped(),
			this.#dismissedDoc !== null
				? this.#dismissedDoc.read()
				: Promise.resolve(this.#dismissedFallback),
		]);
		return assembleSuggestedRelease(
			listing,
			suggestions,
			unshipped,
			dismissedKey,
		);
	}

	/** One plan for `{ picks: [{ name, bump?, version? }] }`. */
	readonly shipPlan = async (request: Request): Promise<Response> => {
		const body = PICKS.safeParse(await request.json().catch(() => null));
		if (!body.success) {
			return Response.json(
				{ error: "send { picks: [{ name, bump?, version? }] }" },
				{ status: 400 },
			);
		}
		try {
			return Response.json(await this.#composer.compose(body.data.picks));
		} catch (error) {
			if (error instanceof ComposeError) {
				return Response.json({ error: error.message }, { status: 400 });
			}
			throw error;
		}
	};
}
