import type {
  ChoiceAnswer,
  DecisionAnswer,
  DecisionAnswers,
  DecisionProvider,
  DecisionQuestion,
  DecisionQuestions,
  DecisionRequest,
  DecisionResult,
  DecisionUsage,
  FetchLike,
  NoulAnswer,
  ScoreAnswer
} from './types';

export interface TypeSafeDecisionConfig {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  fetch?: FetchLike;
}

const DEFAULT_MODEL = 'jev-latest';
const DEFAULT_BASE_URL = 'https://api.typesafe.ai';

function normalizeAnswer(name: string, question: DecisionQuestion, raw: unknown): DecisionAnswer {
  if (!raw || typeof raw !== 'object') throw new Error(`TypeSafe response missing answer for "${name}"`);
  const record = raw as Record<string, unknown>;

  if (question.type === 'noul') {
    if (typeof record.noul !== 'number') throw new Error(`TypeSafe noul answer "${name}" is not numeric`);
    const answer: NoulAnswer = { type: 'noul', noul: record.noul };
    return answer;
  }

  if (question.type === 'choice') {
    if (typeof record.choice !== 'string' || !Object.hasOwn(question.criteria, record.choice))
      throw new Error(`TypeSafe choice answer "${name}" returned invalid option "${String(record.choice)}"`);
    const probabilities =
      record.probabilities && typeof record.probabilities === 'object'
        ? (record.probabilities as Record<string, number>)
        : { [record.choice]: typeof record.confidence === 'number' ? record.confidence : 1 };
    const confidence = typeof record.confidence === 'number' ? record.confidence : (probabilities[record.choice] ?? 1);
    const answer: ChoiceAnswer = {
      type: 'choice',
      choice: record.choice,
      confidence,
      probabilities
    };
    return answer;
  }

  if (typeof record.score !== 'number') throw new Error(`TypeSafe score answer "${name}" is not numeric`);
  const probabilities =
    record.probabilities && typeof record.probabilities === 'object'
      ? Object.fromEntries(
          Object.entries(record.probabilities as Record<string, unknown>).map(([k, v]) => [k, Number(v)])
        )
      : {};
  const confidence = typeof record.confidence === 'number' ? record.confidence : 1;
  const answer: ScoreAnswer = {
    type: 'score',
    score: record.score,
    confidence,
    probabilities
  };
  return answer;
}

export class TypeSafeDecisionProvider implements DecisionProvider {
  readonly name = 'typesafe';
  readonly defaultModel: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchFn: FetchLike;

  constructor(config: TypeSafeDecisionConfig) {
    if (!config.apiKey) throw new Error('TYPESAFE_API_KEY is required for the TypeSafe provider');
    this.apiKey = config.apiKey;
    this.defaultModel = config.model ?? DEFAULT_MODEL;
    this.baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, '');
    this.fetchFn = config.fetch ?? globalThis.fetch;
  }

  async decide<Q extends DecisionQuestions>(request: DecisionRequest<Q>): Promise<DecisionResult<Q>> {
    const started = performance.now();
    const model = request.model ?? this.defaultModel;
    const url = `${this.baseUrl}/v1/systemone`;
    const body = {
      model,
      state: request.state,
      questions: request.questions
    };

    const response = await this.fetchFn(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body),
      signal: request.signal
    });

    const raw = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (!response.ok || !raw) {
      throw new Error(
        `TypeSafe request failed (${response.status}): ${raw ? JSON.stringify(raw) : response.statusText}`
      );
    }

    const rawAnswers = (raw.answers ?? {}) as Record<string, unknown>;
    const normalized: Record<string, DecisionAnswer> = {};
    for (const [key, question] of Object.entries(request.questions)) {
      normalized[key] = normalizeAnswer(key, question, rawAnswers[key]);
    }

    const rawUsage = raw.usage as Record<string, unknown> | undefined;
    const usage: DecisionUsage | undefined = rawUsage
      ? {
          inputTokens:
            typeof rawUsage.input_tokens === 'number'
              ? rawUsage.input_tokens
              : typeof rawUsage.inputTokens === 'number'
                ? rawUsage.inputTokens
                : undefined,
          outputTokens:
            typeof rawUsage.output_tokens === 'number'
              ? rawUsage.output_tokens
              : typeof rawUsage.outputTokens === 'number'
                ? rawUsage.outputTokens
                : undefined
        }
      : undefined;

    return {
      provider: this.name,
      model: typeof raw.model === 'string' ? raw.model : model,
      answers: normalized as DecisionAnswers<Q>,
      usage,
      latencyMs: Math.round(performance.now() - started),
      rawRequest: { url, body },
      rawResponse: raw
    };
  }
}
