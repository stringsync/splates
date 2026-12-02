import type { PageCopies } from "./indexed-page-copies";

/**
 * Hand one to the page in a test, then open the page again, to see it draw
 * from what the last one kept, as it would across a reload.
 */
export class FakePageCopies implements PageCopies {
	readonly kept = new Map<string, unknown>();

	async load(key: string): Promise<unknown> {
		const value = this.kept.get(key);
		return value === undefined ? null : structuredClone(value);
	}

	save(key: string, value: unknown): void {
		this.kept.set(key, value);
	}
}
