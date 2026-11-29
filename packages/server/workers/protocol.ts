import { z } from "zod";

/**
 * Turns frames into what a `WorkerSocket` carries and back, and settles which
 * version two ends speak. A `WorkerSession` uses it for every frame; reach for
 * it directly only to speak the protocol without one.
 */
export class WorkerProtocol {
	private constructor() {}

	/** The version this end speaks, sent in every hello and welcome. */
	// Bump the major for a change an older end would misread.
	static readonly version = "1.5";

	static readonly headerBytes = 8;

	/**
	 * The most one frame may hold, encoded. Each frame is one WebSocket
	 * message and a message past the receiver's limit closes the socket, so
	 * a larger one is split by whoever makes it, or refused at send.
	 */
	static readonly maxFrameBytes = 4 * 1024 * 1024;

	/** The most a data frame carries; `write` splits what is longer. */
	static readonly maxDataBytes = 1024 * 1024;

	/** What a server's WebSocket takes in a message, well above `maxFrameBytes`. */
	static readonly maxPayloadBytes = 32 * 1024 * 1024;

	/** How many bytes `frame` takes encoded. */
	static size(frame: Frame): number {
		return frame.type === "data"
			? WorkerProtocol.headerBytes + frame.bytes.byteLength
			: Buffer.byteLength(JSON.stringify(frame));
	}

	static encode(frame: Frame): string | Uint8Array {
		// Control frames go as JSON text; data goes as binary, a channel id and
		// seq (big-endian u32 each) ahead of the bytes, so output streams
		// without base64.
		if (frame.type !== "data") {
			return JSON.stringify(frame);
		}
		const encoded = new Uint8Array(
			WorkerProtocol.headerBytes + frame.bytes.byteLength,
		);
		const view = new DataView(encoded.buffer);
		view.setUint32(0, frame.channel);
		view.setUint32(4, frame.seq);
		encoded.set(frame.bytes, WorkerProtocol.headerBytes);
		return encoded;
	}

	/** Throws on anything that is not a frame, which ends the connection. */
	static decode(encoded: string | Uint8Array): Frame {
		if (typeof encoded === "string") {
			return frameSchema.parse(JSON.parse(encoded)) as Frame;
		}
		if (encoded.byteLength < WorkerProtocol.headerBytes) {
			throw new Error(
				`a data frame needs an ${WorkerProtocol.headerBytes}-byte header, got ${encoded.byteLength} bytes`,
			);
		}
		const view = new DataView(
			encoded.buffer,
			encoded.byteOffset,
			encoded.byteLength,
		);
		return {
			type: "data",
			channel: view.getUint32(0),
			seq: view.getUint32(4),
			bytes: encoded.subarray(WorkerProtocol.headerBytes),
		};
	}

	/**
	 * Settles on the lower minor and the capabilities both ends have; another
	 * major cannot be read, so it is refused with a reason the server
	 * shows when it drains that worker.
	 */
	static negotiate(
		ours: { protocol: string; capabilities: string[] },
		theirs: { protocol: string; capabilities: string[] },
	): Negotiated {
		const [ourMajor, ourMinor] = parseVersion(ours.protocol);
		const [theirMajor, theirMinor] = parseVersion(theirs.protocol);
		if (Number.isNaN(theirMajor) || ourMajor !== theirMajor) {
			return {
				ok: false,
				refused: true,
				reason: `speaks protocol ${theirs.protocol}, and this end speaks ${ours.protocol}: update the older one`,
			};
		}
		const shared = new Set(theirs.capabilities);
		return {
			ok: true,
			protocol: `${ourMajor}.${Math.min(ourMinor, theirMinor)}`,
			capabilities: ours.capabilities.filter((name) => shared.has(name)),
		};
	}
}

/** The capability of a worker that restarts on another build when its server sends `update`. */
export const UPDATE = "update";

/** The capability of a server that frees what a worker runs when the worker sends `leaving`, as a spot reclaim's notice does. */
export const LEAVING = "leaving";

/** The capability of a worker whose `stopUnder` honors `exclude` and its descendants. */
export const STOP_UNDER_EXCLUDE = "stop-under-exclude";

/** A JSON value, as control frames carry them. */
export type Json =
	| string
	| number
	| boolean
	| null
	| Json[]
	| { [key: string]: Json };

/** Each channel's last seq one end holds, as `[channel, seq]` pairs. */
export type Held = [channel: number, seq: number][];

/**
 * Every frame on the link between a server and a worker. Those naming a
 * `channel` carry its seq and are kept until acked, so they survive a
 * reconnect; the rest belong to one connection and are never replayed.
 */
export type Frame =
	| {
			type: "hello";
			protocol: string;
			capabilities: string[];
			id: string;
			info: { [key: string]: Json };
			/** The worker session's id, new each time a worker starts. */
			session: string;
			held: Held;
			/**
			 * The key it joined with, sent only after the server proved
			 * itself, for a worker that kept the server's public key.
			 */
			key?: string;
	  }
	| {
			type: "welcome";
			protocol: string;
			capabilities: string[];
			/** The server session's id, new each time a server starts. */
			session: string;
			held: Held;
	  }
	/** A worker's first frame when it keeps the server's public key: asks it to sign `nonce`. */
	| { type: "challenge"; nonce: string }
	/** The server's answer: its signature over the nonce and its `session`. */
	| { type: "proof"; session: string; signature: string }
	| {
			type: "refuse";
			reason: string;
			/** The build the server runs, for a worker turned away for its major to restart on; absent from one before 1.3. */
			update?: string;
	  }
	/** Asks a worker that offers `update` to restart on the server's `build`, once nothing of its own runs on it. */
	| { type: "update"; build: string }
	/** Tells the server the worker is about to be taken from under it, for it to carry its agents elsewhere at once. */
	| { type: "leaving"; reason: string }
	| { type: "open"; channel: number; seq: number; kind: string; params: Json }
	| { type: "message"; channel: number; seq: number; body: Json }
	| { type: "data"; channel: number; seq: number; bytes: Uint8Array }
	| { type: "close"; channel: number; seq: number }
	| { type: "ack"; acks: Held }
	| { type: "ping"; n: number }
	| { type: "pong"; n: number };

/** A frame that belongs to a channel, so it has a seq and is replayed. */
export type ChannelFrame = Extract<Frame, { channel: number }>;

/** What one end makes of the other's version, from its hello or welcome. */
export type Negotiated =
	| { ok: true; protocol: string; capabilities: string[] }
	/**
	 * `refused` when the other end turned this one away, rather than the
	 * link going; `update`, the build a server that refused a worker
	 * runs, for the worker to restart on.
	 */
	| { ok: false; reason: string; refused: boolean; update?: string };

const json: z.ZodType<Json> = z.lazy(() =>
	z.union([
		z.string(),
		z.number(),
		z.boolean(),
		z.null(),
		z.array(json),
		z.record(z.string(), json),
	]),
);
const id = z.number().int().nonnegative();
const held = z.array(z.tuple([id, id]));
const frameSchema = z.discriminatedUnion("type", [
	z.object({
		type: z.literal("hello"),
		protocol: z.string(),
		capabilities: z.array(z.string()),
		id: z.string(),
		info: z.record(z.string(), json),
		session: z.string(),
		held,
		key: z.string().optional(),
	}),
	z.object({ type: z.literal("challenge"), nonce: z.string() }),
	z.object({
		type: z.literal("proof"),
		session: z.string(),
		signature: z.string(),
	}),
	z.object({
		type: z.literal("welcome"),
		protocol: z.string(),
		capabilities: z.array(z.string()),
		session: z.string(),
		held,
	}),
	z.object({
		type: z.literal("refuse"),
		reason: z.string(),
		update: z.string().optional(),
	}),
	z.object({ type: z.literal("update"), build: z.string() }),
	z.object({ type: z.literal("leaving"), reason: z.string() }),
	z.object({
		type: z.literal("open"),
		channel: id,
		seq: id,
		kind: z.string(),
		params: json,
	}),
	z.object({
		type: z.literal("message"),
		channel: id,
		seq: id,
		body: json,
	}),
	z.object({ type: z.literal("close"), channel: id, seq: id }),
	z.object({ type: z.literal("ack"), acks: held }),
	z.object({ type: z.literal("ping"), n: id }),
	z.object({ type: z.literal("pong"), n: id }),
]);

function parseVersion(version: string): [major: number, minor: number] {
	const match = /^(\d+)\.(\d+)$/.exec(version);
	return match
		? [Number(match[1]), Number(match[2])]
		: [Number.NaN, Number.NaN];
}
