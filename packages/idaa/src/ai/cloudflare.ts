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

export interface CloudflareDecisionConfig {
  accountId: string;
  apiToken: string;
  model?: string;
  baseUrl?: string;
  fetch?: FetchLike;
}

const DEFAULT_MODEL = '@cf/cloudflare/clef-flash';
const DEFAULT_BASE_URL = 'https://api.cloudflare.com/client/v4';

const SHORT_MODELS: Record<string, string> = {
  clef: '@cf/cloudflare/clef',
  'clef-flash': '@cf/cloudflare/clef-flash',
  'clef-omni': '@cf/cloudflare/clef-omni'
};

export function normalizeCloudflareModel(model: string): { pathModel: string; bodyModel: string } {
  const pathModel = SHORT_MODELS[model] ?? model;
  const bodyModel = pathModel.includes('/') ? (pathModel.split('/').pop() ?? pathModel) : pathModel;
  return { pathModel, bodyModel };
}

function normalizeAnswer(name: string, question: DecisionQuestion, raw: unknown): DecisionAnswer {
  if (!raw || typeof raw !== 'object') throw new Error(`Cloudflare response missing answer for "${name}"`);
  const record = raw as Record<string, unknown>;

  if (question.type === 'noul') {
    if (typeof record.noul !== 'number') throw new Error(`Cloudflare noul answer "${name}" is not numeric`);
    const answer: NoulAnswer = { type: 'noul', noul: record.noul };
    return answer;
  }

  if (question.type === 'choice') {
    if (typeof record.choice !== 'string' || !Object.hasOwn(question.criteria, record.choice))
      throw new Error(`Cloudflare choice answer "${name}" returned invalid option "${String(record.choice)}"`);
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

  if (typeof record.score !== 'number') throw new Error(`Cloudflare score answer "${name}" is not numeric`);
  const probabilities =
    record.probabilities && typeof record.probabilities === 'object'
      ? (record.probabilities as Record<string, number>)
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

export class CloudflareDecisionProvider implements DecisionProvider {
  readonly name = 'cloudflare';
  readonly defaultModel: string;
  private readonly accountId: string;
  private readonly apiToken: string;
  private readonly baseUrl: string;
  private readonly fetchFn: FetchLike;

  constructor(config: CloudflareDecisionConfig) {
    if (!config.accountId) throw new Error('CLOUDFLARE_ACCOUNT_ID is required for the Cloudflare provider');
    if (!config.apiToken) throw new Error('CLOUDFLARE_API_TOKEN is required for the Cloudflare provider');
    this.accountId = config.accountId;
    this.apiToken = config.apiToken;
    this.defaultModel = normalizeCloudflareModel(config.model ?? DEFAULT_MODEL).pathModel;
    this.baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, '');
    this.fetchFn = config.fetch ?? globalThis.fetch;
  }

  async decide<Q extends DecisionQuestions>(request: DecisionRequest<Q>): Promise<DecisionResult<Q>> {
    const started = performance.now();
    const { pathModel, bodyModel } = normalizeCloudflareModel(request.model ?? this.defaultModel);
    const url = `${this.baseUrl}/accounts/${this.accountId}/ai/run/${pathModel}`;
    const body = {
      model: bodyModel,
      state: request.state,
      questions: request.questions
    };

    const response = await this.fetchFn(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body),
      signal: request.signal
    });

    const raw = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (!response.ok) {
      const detail = raw ? JSON.stringify(raw) : response.statusText;
      throw new Error(`Cloudflare AI request failed (${response.status}): ${detail}`);
    }
    if (!raw || raw.success === false) {
      throw new Error(`Cloudflare AI returned an error: ${JSON.stringify(raw?.errors ?? raw)}`);
    }

    const payload = (raw.result && typeof raw.result === 'object' ? raw.result : raw) as Record<string, unknown>;
    const rawAnswers = (payload.answers ?? {}) as Record<string, unknown>;
    const normalized: Record<string, DecisionAnswer> = {};
    for (const [key, question] of Object.entries(request.questions)) {
      normalized[key] = normalizeAnswer(key, question, rawAnswers[key]);
    }

    const rawUsage = payload.usage as Record<string, unknown> | undefined;
    const usage: DecisionUsage | undefined = rawUsage
      ? {
          inputTokens: typeof rawUsage.input_tokens === 'number' ? rawUsage.input_tokens : undefined,
          outputTokens: typeof rawUsage.output_tokens === 'number' ? rawUsage.output_tokens : undefined
        }
      : undefined;

    return {
      provider: this.name,
      model: typeof payload.model === 'string' ? payload.model : pathModel,
      answers: normalized as DecisionAnswers<Q>,
      usage,
      latencyMs: Math.round(performance.now() - started),
      rawRequest: { url, body },
      rawResponse: raw
    };
  }
}
