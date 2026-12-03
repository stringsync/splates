import { describe, expect, it } from "bun:test";
import { tabIcon, WAITING_ICON } from "./tab-icon";

describe("tabIcon", () => {
	it("keeps the page's own icon while nothing waits and the server is up", () => {
		expect(tabIcon({ offline: false, waiting: false })).toBeUndefined();
	});

	it("dots the icon yellow while agents wait on you", () => {
		expect(tabIcon({ offline: false, waiting: true })).toBe(WAITING_ICON);
		expect(decodeURIComponent(WAITING_ICON)).toContain("#facc15");
	});

	it("shows the sleeping icon while offline, even with agents waiting", () => {
		const asleep = tabIcon({ offline: true, waiting: true });
		expect(asleep).not.toBe(WAITING_ICON);
		expect(decodeURIComponent(asleep ?? "")).toContain("opacity='0.55'");
	});
});
