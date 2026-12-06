import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { json, serving } from "../server/testing";
import { Testing } from "../testing";

/** A `vet` that answers with the args it was given, as one JSON string. */
const ECHO = `f() { printf '{"args":"%s"}' "$*"; }; f`;

describe("dev budgets", () => {
	let deps: Testing;

	beforeEach(async () => {
		deps = await Testing.open();
		deps.config.vet = ECHO;
	});

	afterEach(() => deps.disposeAsync());

	it("runs vet budgets through the repo's vet command, answering with what it prints", async () => {
		await serving(deps, async (_snapshot, port) => {
			const answers = await Promise.all([
				fetch(`http://127.0.0.1:${port}/api/budgets`),
				json(port, "/api/budgets/llm", "PUT", { spend: "2m/month" }),
				json(port, "/api/budgets/llm", "PUT", { spend: null }),
				json(port, "/api/budgets/som/raises", "POST", {
					tokens: "2m",
					for: "4h",
				}),
				json(port, "/api/budgets/som/raises", "POST", {
					tokens: "1m",
					for: "1d",
					project: true,
				}),
				json(port, "/api/budgets/raises/3", "DELETE"),
				json(port, "/api/budgets/llm/pause", "PUT", { for: "1d" }),
				json(port, "/api/budgets/llm/pause", "DELETE"),
			]);

			expect(
				await Promise.all(
					answers.map(async (each) => (await each.json()).args),
				),
			).toEqual([
				"budgets --format json",
				"budgets set llm 2m/month --format json",
				"budgets reset llm --format json",
				"budgets raise som 2m --for 4h --format json",
				"budgets raise som 1m --for 1d --project --format json",
				"budgets end 3 --format json",
				"budgets pause llm --for 1d --format json",
				"budgets resume llm --format json",
			]);
		});
	});

	it("hands what the page sends to vet as args, never to the shell", async () => {
		await serving(deps, async (_snapshot, port) => {
			const answer = await json(port, "/api/budgets/llm", "PUT", {
				spend: "$(echo pwned)",
			});

			expect((await answer.json()).args).toBe(
				"budgets set llm $(echo pwned) --format json",
			);
		});
	});

	it("refuses with what vet said when it fails", async () => {
		deps.config.vet = `echo "error: expected limits like 5m/day" >&2; exit 1; :`;

		await serving(deps, async (_snapshot, port) => {
			const answer = await json(port, "/api/budgets/llm", "PUT", {
				spend: "5m",
			});

			expect([answer.status, await answer.json()]).toEqual([
				400,
				{ reason: "usage", message: "expected limits like 5m/day" },
			]);
		});
	});

	it("reads an empty report as no budget declared", async () => {
		deps.config.vet = "true; :";

		await serving(deps, async (_snapshot, port) => {
			const answer = await fetch(`http://127.0.0.1:${port}/api/budgets`);
			const body = await answer.json();

			expect([answer.status, body.declared, body.roles.length]).toEqual([
				200,
				false,
				2,
			]);
		});
	});

	it("answers with the models vet budgets reports, not a config of its own", async () => {
		deps.config.vet = `printf '%s' '{"declared":false,"roles":[],"models":{"som":[{"effort":"default","model":"jev-latest","from":"vet.config.ts"}],"llm":[]}}'; :`;

		await serving(deps, async (_snapshot, port) => {
			const body = await (
				await fetch(`http://127.0.0.1:${port}/api/budgets`)
			).json();

			expect(body.models).toEqual({
				som: [
					{
						effort: "default",
						model: "jev-latest",
						from: "vet.config.ts",
						inputPrice: null,
					},
				],
				llm: [],
			});
		});
	});

	it("refuses a role that is not som or llm", async () => {
		await serving(deps, async (_snapshot, port) => {
			const answer = await json(port, "/api/budgets/gpt/raises", "POST", {
				tokens: "1m",
			});

			expect(answer.status).toBe(400);
		});
	});
});
