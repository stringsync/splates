/** A question a step puts to the user. */
export type Prompt =
	| { kind: "confirm"; question: string }
	| { kind: "link"; url: string; code?: string }
	| { kind: "ask"; question: string };

/** The line `run` writes when a step asks: the prompt, under an id its answer names. */
export type PromptLine = { type: "prompt"; id: string } & Prompt;

/** The line `run` writes when a prompt it wrote no longer wants an answer. */
export interface WithdrawnLine {
	type: "withdrawn";
	id: string;
}

/**
 * The line splates writes to a running step's stdin to answer prompt `id`:
 * `true` or `false` for a confirm, the text for an ask, anything for a link.
 */
export interface AnswerLine {
	type: "answer";
	id: string;
	value?: unknown;
}

/** Where prompt lines go. */
export interface PromptSink {
	send(line: PromptLine | WithdrawnLine): void;
}

/** Where the answers come from: a stream of answer lines, opened once a step asks. */
export interface AnswerInput {
	open(): ReadableStream<Uint8Array>;
}

/** What a step's prompts are put through. */
export interface Prompts {
	/** Puts `prompt` to the user and resolves to the answer's value. */
	ask(prompt: Prompt, signal?: AbortSignal): Promise<unknown>;
}

/** Prompts where nobody can answer, as in `done`: each fails the step. */
export const noPrompts: Prompts = {
	ask: async (prompt) => {
		throw new Error(
			`The step asked (${prompt.kind}) where nobody can answer: only run asks`,
		);
	},
};
