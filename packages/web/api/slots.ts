import type { SlotsSnapshot } from "@splates/server/slots";
import { ApiError, answered, send, sendJson } from "./api-error";

/** Machine-wide soft agent slot limit and live usage. */
export async function readSlots(): Promise<SlotsSnapshot> {
	const response = await answered("/api/slots");
	if (!response.ok) {
		throw new ApiError("error", `/api/slots: ${response.status}`);
	}
	return (await response.json()) as SlotsSnapshot;
}

/** Saves the machine-wide base agent slot limit (whole number from 1). */
export async function setBaseSlots(baseLimit: number): Promise<SlotsSnapshot> {
	return (await sendJson("/api/slots", "PATCH", {
		baseLimit,
	})) as SlotsSnapshot;
}

/** Temporarily raises the agent slot limit by +4 until the waiting queue drains. */
export async function boostSlots(): Promise<SlotsSnapshot> {
	return (await send("/api/slots/boost", { method: "POST" })) as SlotsSnapshot;
}

/** Reverts any active temporary slot boost back to the base limit. */
export async function revertSlots(): Promise<SlotsSnapshot> {
	return (await send("/api/slots/revert", { method: "POST" })) as SlotsSnapshot;
}

/** Dismisses the headroom boost nudge until the waiting queue drains. */
export async function dismissSlotNudge(): Promise<SlotsSnapshot> {
	return (await send("/api/slots/dismiss", {
		method: "POST",
	})) as SlotsSnapshot;
}
