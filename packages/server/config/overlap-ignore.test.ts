import { describe, expect, it } from "bun:test";
import { checkOverlapIgnore, isOverlapIgnored } from "./overlap-ignore";

describe("overlapIgnore", () => {
	it("ignores common lockfiles at the root and in subdirectories by default", () => {
		const ignored = isOverlapIgnored();

		expect(ignored("bun.lock")).toBe(true);
		expect(ignored("packages/web/bun.lock")).toBe(true);
		expect(ignored("bun.lockb")).toBe(true);
		expect(ignored("package-lock.json")).toBe(true);
		expect(ignored("sub/pnpm-lock.yaml")).toBe(true);
		expect(ignored("yarn.lock")).toBe(true);
		expect(ignored("src/index.ts")).toBe(false);
		expect(ignored("package.json")).toBe(false);
	});

	it("combines configured globs with the default lockfiles", () => {
		const ignored = isOverlapIgnored(["package.json", "docs/generated/**"]);

		expect(ignored("bun.lock")).toBe(true);
		expect(ignored("package.json")).toBe(true);
		expect(ignored("docs/generated/api.md")).toBe(true);
		expect(ignored("docs/guide.md")).toBe(false);
		expect(ignored("packages/app/package.json")).toBe(false);
	});

	it("normalizes leading ./ prefixes on patterns and paths", () => {
		const ignored = isOverlapIgnored(["./package.json"]);

		expect(ignored("./package.json")).toBe(true);
		expect(ignored("package.json")).toBe(true);
		expect(ignored("./bun.lock")).toBe(true);
	});

	it("refuses malformed overlapIgnore values", () => {
		expect(() => checkOverlapIgnore(undefined)).not.toThrow();
		expect(() => checkOverlapIgnore(["package.json"])).not.toThrow();
		expect(() => checkOverlapIgnore("package.json")).toThrow("overlapIgnore");
		expect(() => checkOverlapIgnore([""])).toThrow("overlapIgnore");
		expect(() => checkOverlapIgnore([123])).toThrow("overlapIgnore");
	});
});
