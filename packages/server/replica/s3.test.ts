import { beforeEach, describe, expect, it } from "bun:test";
import { Duration } from "core/time";
import { FakeS3, S3Replica } from "./testing";

describe("S3Replica", () => {
	const keys = { accessKeyId: "AK", secretAccessKey: "S" };
	let s3: FakeS3;
	beforeEach(() => {
		s3 = new FakeS3("records", keys);
	});

	it("says what the store answered when it refuses the keys", async () => {
		const replica = new S3Replica({
			endpoint: "https://store.example/",
			bucket: "records",
			credentials: async () => ({ ...keys, secretAccessKey: "WRONG" }),
			fetch: s3.fetch,
		});

		expect(replica.put("values/a", new Uint8Array([1]))).rejects.toThrow(
			"s3://records: PUT /records/values/a answered 403: SignatureDoesNotMatch",
		);
	});

	it("keeps everything under its prefix", async () => {
		const replica = new S3Replica({
			endpoint: "https://store.example",
			bucket: "records",
			prefix: "/splates/",
			credentials: async () => keys,
			fetch: s3.fetch,
		});

		await replica.put("values/a", new Uint8Array([1]));

		expect([...s3.objects.keys()]).toEqual(["splates/values/a"]);
	});

	it("aborts a hanging request after the configured timeout", async () => {
		const hanging = ((_input: string | URL, init?: RequestInit) =>
			new Promise<Response>((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () =>
					reject(new DOMException("aborted", "AbortError")),
				);
			})) as unknown as typeof globalThis.fetch;
		const replica = new S3Replica({
			endpoint: "https://store.example",
			bucket: "records",
			credentials: async () => keys,
			fetch: hanging,
			timeout: Duration.ms(30),
		});

		expect(replica.put("values/a", new Uint8Array([1]))).rejects.toThrow(
			"s3://records: PUT /records/values/a timed out after 30ms",
		);
	});

	it("sends a request again when the store answers a transient 500", async () => {
		let failures = 1;
		const flaky = ((input: string | URL, init?: RequestInit) => {
			if (failures > 0) {
				failures--;
				return Promise.resolve(
					new Response("<Error><Code>InternalError</Code></Error>", {
						status: 500,
					}),
				);
			}
			return s3.fetch(input, init);
		}) as unknown as typeof globalThis.fetch;
		const replica = new S3Replica({
			endpoint: "https://store.example",
			bucket: "records",
			credentials: async () => keys,
			fetch: flaky,
			retryBackoff: Duration.ms(1),
		});

		await replica.put("values/a", new Uint8Array([1]));

		expect([...s3.objects.keys()]).toEqual(["values/a"]);
	});

	it("gives up on a store that keeps answering 503 after three tries", async () => {
		let sent = 0;
		const down = (() => {
			sent++;
			return Promise.resolve(
				new Response("<Error><Code>ServiceUnavailable</Code></Error>", {
					status: 503,
				}),
			);
		}) as unknown as typeof globalThis.fetch;
		const replica = new S3Replica({
			endpoint: "https://store.example",
			bucket: "records",
			credentials: async () => keys,
			fetch: down,
			retryBackoff: Duration.ms(1),
		});

		expect(replica.put("values/a", new Uint8Array([1]))).rejects.toThrow(
			"s3://records: PUT /records/values/a answered 503: ServiceUnavailable",
		);
		expect(sent).toBe(3);
	});
});
