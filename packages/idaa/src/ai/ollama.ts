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

export interface OllamaDecisionConfig {
  model?: string;
  baseUrl?: string;
  apiKey?: string;
  fetch?: FetchLike;
}

const DEFAULT_MODEL = 'tev1';
const DEFAULT_BASE_URL = 'http://127.0.0.1:11434';

function normalizeBaseUrl(raw?: string): string {
  const trimmed = raw?.trim();
  if (!trimmed) return DEFAULT_BASE_URL;
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `http://${trimmed}`;
  return withScheme.replace(/\/$/, '');
}

function clampUnit(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function toNumberMap(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object') return {};
  const result: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const num = Number(value);
    if (Number.isFinite(num)) result[key] = num;
  }
  return result;
}

function normalizeAnswer(name: string, question: DecisionQuestion, raw: unknown): DecisionAnswer {
  if (!raw || typeof raw !== 'object') throw new Error(`Ollama response missing answer for "${name}"`);
  const record = raw as Record<string, unknown>;
  const probabilities = toNumberMap(record.probabilities);

  if (question.type === 'noul') {
    if (typeof record.noul === 'number' && Number.isFinite(record.noul)) {
      const answer: NoulAnswer = { type: 'noul', noul: clampUnit(record.noul) };
      return answer;
    }
    const probTrue = probabilities.true ?? probabilities.yes ?? probabilities.True ?? probabilities.Yes;
    if (typeof probTrue === 'number' && Number.isFinite(probTrue)) {
      const answer: NoulAnswer = { type: 'noul', noul: clampUnit(probTrue) };
      return answer;
    }
    if (typeof record.choice === 'string') {
      const lower = record.choice.toLowerCase();
      const conf = typeof record.confidence === 'number' && Number.isFinite(record.confidence) ? record.confidence : 1;
      if (lower === 'true' || lower === 'yes') return { type: 'noul', noul: clampUnit(conf) };
      if (lower === 'false' || lower === 'no') return { type: 'noul', noul: clampUnit(1 - conf) };
    }
    throw new Error(`Ollama noul answer "${name}" did not contain a numeric probability`);
  }

  if (question.type === 'choice') {
    if (typeof record.choice !== 'string' || !Object.hasOwn(question.criteria, record.choice)) {
      throw new Error(`Ollama choice answer "${name}" returned invalid option "${String(record.choice)}"`);
    }
    const probs =
      Object.keys(probabilities).length > 0
        ? probabilities
        : { [record.choice]: typeof record.confidence === 'number' ? record.confidence : 1 };
    const confidence = typeof record.confidence === 'number' ? record.confidence : (probs[record.choice] ?? 1);
    const answer: ChoiceAnswer = {
      type: 'choice',
      choice: record.choice,
      confidence: clampUnit(confidence),
      probabilities: probs
    };
    return answer;
  }

  const scoreVal = typeof record.score === 'number' ? record.score : Number(record.score);
  if (!Number.isFinite(scoreVal)) throw new Error(`Ollama score answer "${name}" is not numeric`);
  const confidence = typeof record.confidence === 'number' ? record.confidence : 1;
  const answer: ScoreAnswer = {
    type: 'score',
    score: scoreVal,
    confidence: clampUnit(confidence),
    probabilities
  };
  return answer;
}

export class OllamaDecisionProvider implements DecisionProvider {
  readonly name = 'ollama';
  readonly defaultModel: string;
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly fetchFn: FetchLike;

  constructor(config: OllamaDecisionConfig = {}) {
    this.defaultModel = config.model ?? DEFAULT_MODEL;
    this.baseUrl = normalizeBaseUrl(config.baseUrl);
    this.apiKey = config.apiKey?.trim() || undefined;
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

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json'
    };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;

    const response = await this.fetchFn(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: request.signal
    });

    const raw = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (!response.ok || !raw) {
      throw new Error(`Ollama request failed (${response.status}): ${raw ? JSON.stringify(raw) : response.statusText}`);
    }

    const rawAnswers = (raw.answers ?? {}) as Record<string, unknown>;
    const normalized: Record<string, DecisionAnswer> = {};
    for (const [key, question] of Object.entries(request.questions)) {
      normalized[key] = normalizeAnswer(key, question, rawAnswers[key]);
    }

    const rawUsage = raw.usage as Record<string, unknown> | undefined;
    const inputTokens =
      typeof rawUsage?.input_tokens === 'number'
        ? rawUsage.input_tokens
        : typeof rawUsage?.inputTokens === 'number'
          ? rawUsage.inputTokens
          : typeof raw.prompt_eval_count === 'number'
            ? raw.prompt_eval_count
            : undefined;
    const outputTokens =
      typeof rawUsage?.output_tokens === 'number'
        ? rawUsage.output_tokens
        : typeof rawUsage?.outputTokens === 'number'
          ? rawUsage.outputTokens
          : typeof raw.eval_count === 'number'
            ? raw.eval_count
            : undefined;
    const usage: DecisionUsage | undefined =
      inputTokens !== undefined || outputTokens !== undefined ? { inputTokens, outputTokens } : undefined;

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
