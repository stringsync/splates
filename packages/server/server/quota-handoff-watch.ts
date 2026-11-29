import { type AsyncResource, Disposer } from "core/disposable";
import {
	AutopickStore,
	autopicked,
	cachedFor,
	classificationKey,
	contextOf,
	type DecideContext,
	type ExhaustedPlans,
	type JudgeFor,
	journalPick,
	MAX_HANDOFF_CHAIN,
	pickHandoff,
	planOf,
	projectJudge,
	recordOf,
	setOf,
	wordsOf,
	wordsSoFar,
} from "../autopick";
import {
	type Conversation,
	type Conversations,
	currentModelOf,
	type Limit,
	type QuotaExhaustion,
	quotaExhaustedTurn,
	SERVER_TOLD,
	textOf,
} from "../conversations";
import {
	isAntigravity,
	limitsForModel,
	mostUsed,
	pickSettings,
	Roster,
	splatesHome,
} from "../models";
import { quotaHandOffReference } from "../plans";
import type { Journal } from "../records";
import { FsStorage } from "../storage";
import type { Project } from "./project-types";

/** Dependencies for `QuotaHandoffWatch`. */
export interface QuotaHandoffDeps {
	conversations: Conversations;
	exhausted: ExhaustedPlans;
	context: (now: Date, images: boolean) => Promise<DecideContext>;
	/** Reads task words and cached classification when a manually started conversation is on a task. */
	taskContext?: (task: string) => Promise<{
		words: { subject: string; detail: string };
		cached: ReturnType<typeof cachedFor>;
	} | null>;
	judge?: JudgeFor;
	journal?: Journal;
	now?: () => Date;
	log: { error(message: string): void };
}

/**
 * Watches conversations for turns that stop or fail because the active agent
 * ran out of quota, delegates replacement selection to Autopick while
 * preventing handoff crash loops, and executes the handoff automatically.
 * When Autopick finds no eligible replacement with quota left, the
 * conversation is left in its failed state untouched.
 */
export class QuotaHandoffWatch implements AsyncResource {
	private readonly disposer = new Disposer();
	private readonly inFlight = new Set<string>();
	private readonly checked = new Map<string, string>();
	private readonly pending = new Set<Promise<void>>();
	private disposed = false;

	constructor(private readonly deps: QuotaHandoffDeps) {}

	/** Starts watching a project's conversations; returns a disposer callback. */
	static beginForProject(
		project: Project,
		conversations: Conversations,
		exhausted: ExhaustedPlans,
		slug: () => Promise<string | null> = async () => null,
	): () => void {
		const watch = new QuotaHandoffWatch({
			conversations,
			exhausted,
			context: (now, images) =>
				contextOf(
					project,
					conversations,
					now,
					images ? [{ name: "image", mimeType: "image/png" }] : [],
				),
			taskContext: async (task) => {
				const record = await recordOf(project, { task }).catch(() => null);
				if (record === null) {
					return null;
				}
				const words = await wordsOf(project, record);
				const key = classificationKey(words.subject, words.detail, []);
				return { words, cached: cachedFor(record, key) };
			},
			judge: (who) => projectJudge(project, slug, who),
			journal: project.journal,
			log: project.log,
		});
		watch.start();
		return () => void watch.disposeAsync();
	}

	/** Starts watching General (projectless) conversations; returns a disposer callback. */
	static beginForGeneral(
		conversations: Conversations,
		exhausted: ExhaustedPlans,
		{
			fs,
			home,
			log,
		}: {
			fs: Project["fs"];
			home: string;
			log: { error(message: string): void };
		},
	): () => void {
		const watch = new QuotaHandoffWatch({
			conversations,
			exhausted,
			context: async (now, images) => ({
				images,
				sights: await conversations.sights(),
				rules: await new AutopickStore(`${home}/auto-pick.json`, {
					fs,
				}).rules(),
				agents: await Roster.in(new FsStorage(home, fs)).agents(),
				runnable: conversations.agents.map((each) => each.id),
				limits: await conversations.limits(),
				avoided: (await conversations.health?.avoided(now)) ?? [],
				offered: await conversations.settings(),
				now,
			}),
			log,
		});
		watch.start();
		return () => void watch.disposeAsync();
	}

	/** Subscribes to conversation end events. */
	start(): void {
		this.disposer.defer(
			this.deps.conversations.events.on("ended", (id) => {
				if (this.disposed) {
					return;
				}
				const work = this.handleEnded(id)
					.catch((error: unknown) => {
						if (!this.disposed) {
							this.deps.log.error(
								`quota handoff check failed for ${id}: ${String(error)}`,
							);
						}
					})
					.finally(() => {
						this.pending.delete(work);
					});
				this.pending.add(work);
			}),
		);
	}

	/** Evaluates whether conversation `id` stopped due to spent quota and hands it off if possible. */
	async handleEnded(id: string): Promise<void> {
		if (this.disposed || this.inFlight.has(id)) {
			return;
		}
		const conversation = await this.deps.conversations
			.find(id)
			.catch(() => null);
		if (
			conversation === null ||
			conversation.state.archived ||
			conversation.state.handedOffTo !== undefined
		) {
			return;
		}
		const key = failureKey(conversation);
		if (this.checked.get(id) === key) {
			return;
		}

		const now = (this.deps.now ?? (() => new Date()))();
		let allLimits = await this.deps.conversations.limits();
		let exhausted = quotaExhaustedTurn(conversation.state, allLimits, now);

		// When a turn fails with a generic error, pull fresh limits once for that
		// agent to see whether a plan window just hit 100%.
		if (exhausted === null && conversation.state.error !== null) {
			const fresh = await this.deps.conversations.refreshAgentLimits(
				conversation.state.agent,
			);
			if (fresh.length > 0) {
				conversation.hear(fresh);
				allLimits = await this.deps.conversations.limits();
				exhausted = quotaExhaustedTurn(conversation.state, allLimits, now);
			}
		}

		this.checked.set(id, key);
		if (exhausted === null || this.disposed) {
			return;
		}

		this.inFlight.add(id);
		try {
			await this.handOff(conversation, allLimits, now, exhausted);
		} finally {
			this.inFlight.delete(id);
		}
	}

	async disposeAsync(): Promise<void> {
		this.disposed = true;
		this.disposer.dispose();
		await Promise.all([...this.pending]);
	}

	private async handOff(
		conversation: Conversation,
		allLimits: Record<string, Limit[]>,
		now: Date,
		exhausted: QuotaExhaustion,
	): Promise<void> {
		const { state } = conversation;
		const model = currentModelOf(state);
		const failedPlan = planOf({
			agent: state.agent,
			...(model === undefined ? {} : { model }),
		});
		const priorChain = state.handoffChain ?? [];

		// Always record the failed plan as exhausted right away so concurrent
		// conversations and immediate retries avoid crash-looping onto it.
		const agentLimits =
			state.usage.limits.length > 0
				? state.usage.limits
				: (allLimits[state.agent] ?? []);
		const spentLimit = mostUsedLimitOf(state.agent, model, agentLimits, now);
		const resetAt = resetDateOf(spentLimit, now);
		this.deps.exhausted.mark(failedPlan, now, resetAt);

		if (priorChain.length >= MAX_HANDOFF_CHAIN) {
			return;
		}
		const chain = [...new Set([...priorChain, failedPlan])];

		await this.deps.conversations.refreshLimits().catch(() => {});
		if (this.disposed) {
			return;
		}

		const hasImages = state.messages.some((message) =>
			message.parts.some((part) => part.type === "image"),
		);
		const context = await this.deps.context(now, hasImages);
		const excludePlans = new Set([
			...chain,
			...this.deps.exhausted.active(
				now,
				context.limits,
				context.agents,
				context.rules.pace?.spent,
			),
		]);

		let words: { subject: string; detail: string } | null = null;
		let cached: ReturnType<typeof cachedFor> = null;
		if (state.autoPick === null) {
			const fromTask =
				state.task !== null && this.deps.taskContext !== undefined
					? await this.deps.taskContext(state.task).catch(() => null)
					: null;
			if (fromTask !== null) {
				words = fromTask.words;
				cached = fromTask.cached;
			} else {
				words = wordsSoFar(state.messages);
			}
		}

		const picked = await pickHandoff({
			context,
			autoPick: state.autoPick,
			excludePlans,
			words,
			cached,
			judge: this.deps.judge,
			who: {
				...(state.task === null ? {} : { task: state.task }),
				conversation: state.id,
			},
		});
		if (picked === null || this.disposed) {
			return;
		}

		// Re-check after async work in case the conversation was archived or
		// handed off manually while Autopick was running.
		if (
			conversation.state.archived ||
			conversation.state.handedOffTo !== undefined
		) {
			return;
		}

		const cwd = conversation.cwd;
		if (cwd === null) {
			return;
		}
		const {
			task,
			lastBase,
			lastCaller,
			scratch,
			name,
			title,
			pinned,
			parent,
			startedBy,
			automatic,
			automation,
			ship,
			archiveAfterMerge,
		} = conversation.state;
		const queuedTexts = conversation.state.messages
			.filter((each) => each.queued)
			.map((each) => textOf(each).trim())
			.filter((each) => each !== "");
		const fromAgentName =
			this.deps.conversations.agents.find(
				(each) => each.id === conversation.state.agent,
			)?.name ?? conversation.state.agent;
		const reason = quotaHandoffReason(
			fromAgentName,
			exhausted.reason,
			spentLimit !== undefined && spentLimit.used >= 1 ? spentLimit : undefined,
		);

		const transcript = await conversation.keepTranscript();
		const { decision } = picked;
		const settings = pickSettings(
			decision.pick.effort,
			context.offered[decision.pick.agent] ?? [],
		);

		const next = await this.deps.conversations.start(decision.pick.agent, {
			task,
			base: task === null ? null : lastBase,
			caller: task === null ? null : lastCaller,
			cwd,
			...(scratch === true ? { scratch: true } : {}),
			...(decision.pick.model === undefined
				? {}
				: { model: decision.pick.model }),
			settings,
			assigned: true,
			startedBy,
			automatic,
			...(automation === undefined ? {} : { automation }),
			...(ship === undefined ? {} : { ship }),
			...(name === null && title !== null ? { title } : {}),
			handedOffFrom: {
				id: conversation.id,
				reason,
				agent: conversation.state.agent,
				at: now.toISOString(),
			},
			handoffChain: chain,
		});

		if (name !== null) {
			await next.rename(name);
		}
		if (pinned) {
			await next.pin(true);
		}
		if (parent !== null) {
			await next.reparent(parent.id);
		}
		if (archiveAfterMerge === true) {
			next.setArchiveAfterMerge(true);
		}
		next.autopicked(setOf(decision));
		if (this.deps.journal !== undefined) {
			await journalPick(
				this.deps.journal.in(next.id),
				task,
				autopicked(picked, "", now),
			).catch((error: unknown) => this.deps.log.error(String(error)));
		}

		// Record handedOffTo and archive the exhausted conversation only after
		// `next` exists in `conversations`, so the web UI can follow immediately.
		await conversation.handOff({ to: next.id, reason });

		const basePrompt = quotaHandOffReference(task, transcript, fromAgentName);
		const prompt =
			queuedTexts.length === 0
				? basePrompt
				: `${basePrompt}\n\nQueued messages from the person to handle next:\n\n${queuedTexts.join("\n\n")}`;
		void next
			.prompt(prompt, [], undefined, { told: SERVER_TOLD })
			.catch((error: unknown) =>
				this.deps.log.error(
					`could not prompt handed-off conversation ${next.id}: ${String(error)}`,
				),
			);
	}
}

/** Resolves the splates home directory for General's Autopick config and roster. */
export function generalSplatesHome(ps: Project["ps"]): string {
	return splatesHome(ps);
}

function failureKey(conversation: Conversation): string {
	const { messages, status, error } = conversation.state;
	return `${messages.length}:${status}:${error ?? ""}`;
}

function mostUsedLimitOf(
	agentId: string,
	model: string | undefined,
	limits: readonly Limit[],
	now: Date,
): Limit | undefined {
	if (limits.length === 0) {
		return undefined;
	}
	const stub = {
		id: agentId,
		name: agentId,
		argv: agentId === "antigravity" ? ["agy", "acp"] : [],
		models: [],
	};
	const relevant = limitsForModel(
		stub,
		limits,
		isAntigravity(stub) ? (model ?? "gemini") : model,
	);
	return mostUsed(relevant, now);
}

function resetDateOf(limit: Limit | undefined, now: Date): Date | null {
	if (limit === undefined || limit.resets === null) {
		return null;
	}
	const parsed = Date.parse(limit.resets);
	return Number.isFinite(parsed) && parsed > now.getTime()
		? new Date(parsed)
		: null;
}

const WINDOW_LABELS: Readonly<Record<string, string>> = {
	five_hour: "5-hour",
	seven_day: "weekly",
	seven_day_opus: "weekly Opus",
	seven_day_sonnet: "weekly Sonnet",
	month: "monthly",
};

function quotaWindowLabel(window: string): string {
	const known = WINDOW_LABELS[window];
	if (known !== undefined) {
		return known;
	}
	const minutes = /^(\d+)_minutes$/i.exec(window);
	if (minutes !== null) {
		const count = Number(minutes[1]);
		return count > 0 && count % 60 === 0
			? `${count / 60}-hour`
			: `${count}-minute`;
	}
	return window.replaceAll("_", " ").trim();
}

/** Plain-English reason for an automatic quota handoff shown on fork breadcrumbs. */
function quotaHandoffReason(
	fromAgentName: string,
	exhaustedReason: string,
	spentLimit: Limit | undefined,
): string {
	if (spentLimit !== undefined) {
		return `${fromAgentName} ran out of quota (${quotaWindowLabel(spentLimit.window)} limit reached)`;
	}
	const detail = exhaustedReason
		.replace(/\s+/g, " ")
		.replace(/^(?:internal\s+error|error)\s*:\s*/i, "")
		.trim();
	if (detail !== "" && detail.length <= 90) {
		return `${fromAgentName} ran out of quota (${detail})`;
	}
	return `${fromAgentName} ran out of quota`;
}
