/** TypeSafe's Jev (System One) client interface. */
export interface Jev {
	ask(request: JevRequest, opts?: JevAskOptions): Promise<JevReply>;
}

/** Per-request controls for `Jev.ask`. */
export interface JevAskOptions {
	/** Aborts the request and any pending retry wait when signalled. */
	signal?: AbortSignal;
}

/** One state and the questions Jev answers about it together. */
export interface JevRequest {
	/** What the questions are about. A question names its parts by backticked path. */
	state: unknown;
	/** By id, which is for code and never sent as meaning. */
	questions: Record<string, JevQuestion>;
}

/** What Jev answered, plus token usage and resolved model name when reported. */
export interface JevReply {
	/** One answer per question id. Bare numeric answers are normalized to `NoulAnswer`. */
	answers: Record<string, JevAnswer>;
	/** Input tokens spent on the request, when reported. */
	inputTokens?: number;
	/** The resolved model name that answered, such as `jev-1.13.0` when asked for `jev-latest`. */
	model?: string;
}

/** A yes-or-no question, answered with the probability of yes. */
export interface NoulQuestion {
	type: "noul";
	instructions: string;
	/** What a yes and a no each mean, when the line between them is subtle. */
	criteria?: { true: string; false: string };
}

/** A single-selection question over named options and their criteria. */
export interface ChoiceQuestion {
	type: "choice";
	instructions: string;
	criteria: Record<string, string>;
}

/** A numeric rating question over ordered criteria descriptions. */
export interface ScoreQuestion {
	type: "score";
	instructions: string;
	criteria: string[];
}

/** One System One question about the request's state. */
export type JevQuestion = NoulQuestion | ChoiceQuestion | ScoreQuestion;

/** The probability of yes for a `noul` question. */
export interface NoulAnswer {
	type: "noul";
	noul: number;
}

/** The chosen option and distribution for a `choice` question. */
export interface ChoiceAnswer {
	type: "choice";
	choice: string;
	confidence: number;
	probabilities: Record<string, number>;
}

/** The chosen score and distribution for a `score` question. */
export interface ScoreAnswer {
	type: "score";
	score: number;
	confidence: number;
	probabilities: Record<string, number>;
}

/** One parsed answer returned by Jev. */
export type JevAnswer = NoulAnswer | ChoiceAnswer | ScoreAnswer;
