import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { definitionOf, type Key, SETTINGS, Settings, search } from "./settings";
import { setMacForTests } from "./shortcuts";
import "./testing";

/** A browser that answers a request to notify with `answer`. */
const browser = (answer: NotificationPermission) => {
	const fake = {
		permission: "default" as NotificationPermission,
		requestPermission: async () => {
			fake.permission = answer;
			return answer;
		},
	};
	Object.assign(globalThis, { Notification: fake });
	return fake;
};

describe("Settings", () => {
	beforeEach(() => localStorage.clear());
	afterEach(() => Reflect.deleteProperty(globalThis, "Notification"));

	it("reads each setting as its default until set, and keeps what is set", async () => {
		const settings = new Settings(localStorage);
		expect(settings.get("notifications.quietAfter")).toBe(10);
		expect(settings.get("notifications.sound")).toBe(false);

		await settings.set("notifications.quietAfter", 3);
		await settings.set("notifications.sound", true);
		const next = new Settings(localStorage);
		expect(next.get("notifications.quietAfter")).toBe(3);
		expect(next.get("notifications.sound")).toBe(true);
	});

	it("turns notifications on only once the browser allows them, and reads them off once it takes that back", async () => {
		const fake = browser("denied");
		const settings = new Settings(localStorage);
		expect(await settings.set("notifications.on", true)).toBe(false);
		expect(settings.get("notifications.on")).toBe(false);

		fake.requestPermission = async () => {
			fake.permission = "granted";
			return "granted";
		};
		expect(await settings.set("notifications.on", true)).toBe(true);
		expect(new Settings(localStorage).get("notifications.on")).toBe(true);

		fake.permission = "denied";
		expect(settings.get("notifications.on")).toBe(false);
	});

	it("turns ship notifications on independently once the browser allows them", async () => {
		const fake = browser("denied");
		const settings = new Settings(localStorage);
		expect(settings.get("notifications.ships.on")).toBe(false);
		expect(settings.get("notifications.ships.inFront")).toBe(false);
		expect(settings.get("notifications.ships.sound")).toBe(false);
		expect(await settings.set("notifications.ships.on", true)).toBe(false);

		fake.requestPermission = async () => {
			fake.permission = "granted";
			return "granted";
		};
		expect(await settings.set("notifications.ships.on", true)).toBe(true);
		await settings.set("notifications.ships.inFront", true);
		await settings.set("notifications.ships.sound", true);

		const next = new Settings(localStorage);
		expect(next.get("notifications.on")).toBe(false);
		expect(next.get("notifications.ships.on")).toBe(true);
		expect(next.get("notifications.ships.inFront")).toBe(true);
		expect(next.get("notifications.ships.sound")).toBe(true);
	});

	it("leaves out what it no longer knows of, or of the wrong kind", () => {
		localStorage.setItem(
			"splates.settings",
			JSON.stringify({ gone: true, "notifications.quietAfter": "soon" }),
		);
		expect(new Settings(localStorage).get("notifications.quietAfter")).toBe(10);
		localStorage.setItem("splates.settings", "not json");
		expect(new Settings(localStorage).get("notifications.quietAfter")).toBe(10);
	});

	it("keeps a choice only while it is one the setting still offers", async () => {
		const settings = new Settings(localStorage);
		expect(settings.get("appearance.theme")).toBe("system");

		await settings.set("appearance.theme", "dark");
		expect(new Settings(localStorage).get("appearance.theme")).toBe("dark");

		localStorage.setItem(
			"splates.settings",
			JSON.stringify({ "appearance.theme": "chartreuse" }),
		);
		expect(new Settings(localStorage).get("appearance.theme")).toBe("system");
	});

	it("binds a shortcut, taking it from the one that had it, and keeps only one it can press", async () => {
		const settings = new Settings(localStorage);
		expect(settings.get("shortcuts.todos")).toBe("Alt+Mod+KeyT");

		expect(await settings.bind("shortcuts.search", "Alt+Mod+KeyT")).toBe(
			"shortcuts.todos",
		);
		expect(settings.get("shortcuts.search")).toBe("Alt+Mod+KeyT");
		expect(settings.get("shortcuts.todos")).toBe("");
		expect(await settings.bind("shortcuts.fullscreen", "")).toBeNull();
		const next = new Settings(localStorage);
		expect(next.get("shortcuts.todos")).toBe("");
		expect(next.get("shortcuts.fullscreen")).toBe("");

		localStorage.setItem(
			"splates.settings",
			JSON.stringify({ "shortcuts.search": "KeyK" }),
		);
		expect(new Settings(localStorage).get("shortcuts.search")).toBe("Mod+KeyK");
	});

	it("searches by every word, in titles, descriptions and categories", () => {
		const keys = Object.keys(SETTINGS) as Key[];
		expect(search("")).toEqual(keys);
		expect(search("quiet")).toEqual([
			"notifications.on",
			"notifications.quiet",
			"notifications.quietAfter",
		]);
		expect(search("SOUND chime")).toEqual([
			"notifications.sound",
			"notifications.ships.sound",
		]);
		const found = search("notifications");
		const notifications = keys.filter(
			(key) => definitionOf(key).category === "Notifications",
		);
		expect(found).toEqual(expect.arrayContaining(notifications));
		const unrelated = found.filter((key) => {
			const { category, title, description } = definitionOf(key);
			return !`${category} ${title} ${description}`
				.toLowerCase()
				.includes("notifications");
		});
		expect(unrelated).toEqual([]);
		expect(search("nothing like it")).toEqual([]);
	});

	it("opens the next waiting conversation on Ctrl+Shift+M off a Mac, where Ctrl+Alt+M never reaches the page", () => {
		try {
			setMacForTests(true);
			expect(definitionOf("shortcuts.waiting").default).toBe("Alt+Mod+KeyM");
			setMacForTests(false);
			expect(definitionOf("shortcuts.waiting").default).toBe("Ctrl+Shift+KeyM");
		} finally {
			setMacForTests(true);
		}
	});
});
