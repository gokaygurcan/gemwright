export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface NoulQuestion {
  type: 'noul';
  instructions?: string;
  criteria?: {
    true?: string;
    false?: string;
  };
}

export interface ChoiceQuestion<T extends Record<string, string | null> = Record<string, string | null>> {
  type: 'choice';
  instructions?: string;
  criteria: T;
}

export interface ScoreQuestion<
  T extends readonly [string, string, ...string[]] = readonly [string, string, ...string[]]
> {
  type: 'score';
  instructions?: string;
  criteria: T;
}

export type DecisionQuestion = NoulQuestion | ChoiceQuestion | ScoreQuestion;
export type DecisionQuestions = Record<string, DecisionQuestion>;

export interface NoulAnswer {
  type: 'noul';
  noul: number;
}

export interface ChoiceAnswer<K extends string = string> {
  type: 'choice';
  choice: K;
  confidence: number;
  probabilities: Record<K, number>;
}

export interface ScoreAnswer {
  type: 'score';
  score: number;
  confidence: number;
  probabilities: Record<string, number>;
}

export type DecisionAnswer = NoulAnswer | ChoiceAnswer | ScoreAnswer;

export type AnswerFor<Q extends DecisionQuestion> = Q extends NoulQuestion
  ? NoulAnswer
  : Q extends ChoiceQuestion<infer T>
    ? ChoiceAnswer<keyof T & string>
    : Q extends ScoreQuestion
      ? ScoreAnswer
      : never;

export type DecisionAnswers<Q extends DecisionQuestions> = {
  [K in keyof Q]: AnswerFor<Q[K]>;
};

export interface DecisionUsage {
  inputTokens?: number;
  outputTokens?: number;
}

export interface DecisionRequest<Q extends DecisionQuestions = DecisionQuestions> {
  state: JsonValue;
  questions: Q;
  model?: string;
  signal?: AbortSignal;
}

export interface DecisionResult<Q extends DecisionQuestions = DecisionQuestions> {
  provider: string;
  model: string;
  answers: DecisionAnswers<Q>;
  usage?: DecisionUsage;
  latencyMs: number;
  rawRequest?: unknown;
  rawResponse?: unknown;
}

export interface DecisionProvider {
  readonly name: string;
  readonly defaultModel: string;
  decide<Q extends DecisionQuestions>(request: DecisionRequest<Q>): Promise<DecisionResult<Q>>;
}

export function noul(instructions: string, criteria?: NoulQuestion['criteria']): NoulQuestion {
  return criteria ? { type: 'noul', instructions, criteria } : { type: 'noul', instructions };
}

export function choice<const T extends Record<string, string | null>>(
  instructions: string,
  criteria: T
): ChoiceQuestion<T> {
  return { type: 'choice', instructions, criteria };
}

export function score<const T extends readonly [string, string, ...string[]]>(
  instructions: string,
  criteria: T
): ScoreQuestion<T> {
  return { type: 'score', instructions, criteria };
}
