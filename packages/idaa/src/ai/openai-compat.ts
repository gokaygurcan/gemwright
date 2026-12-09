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

export interface OpenAICompatConfig {
  providerName?: string;
  apiKey: string;
  model: string;
  baseUrl?: string;
  headers?: Record<string, string>;
  fetch?: FetchLike;
}

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';

function buildQuestionSchema(question: DecisionQuestion): Record<string, unknown> {
  if (question.type === 'noul') {
    return {
      type: 'object',
      properties: {
        noul: { type: 'number', description: 'Probability of yes between 0 and 1' }
      },
      required: ['noul'],
      additionalProperties: false
    };
  }

  if (question.type === 'choice') {
    return {
      type: 'object',
      properties: {
        choice: { type: 'string', enum: Object.keys(question.criteria) },
        confidence: { type: 'number', description: 'Confidence between 0 and 1' }
      },
      required: ['choice', 'confidence'],
      additionalProperties: false
    };
  }

  return {
    type: 'object',
    properties: {
      score: {
        type: 'integer',
        minimum: 0,
        maximum: question.criteria.length - 1,
        description: `Ordered rubric index from 0 to ${question.criteria.length - 1}`
      },
      confidence: { type: 'number', description: 'Confidence between 0 and 1' }
    },
    required: ['score', 'confidence'],
    additionalProperties: false
  };
}

function clampUnit(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function parseAnswer(name: string, question: DecisionQuestion, raw: unknown): DecisionAnswer {
  if (!raw || typeof raw !== 'object') throw new Error(`Model response missing answer for "${name}"`);
  const record = raw as Record<string, unknown>;

  if (question.type === 'noul') {
    if (typeof record.noul !== 'number') throw new Error(`Invalid noul value for "${name}"`);
    const answer: NoulAnswer = { type: 'noul', noul: clampUnit(record.noul) };
    return answer;
  }

  if (question.type === 'choice') {
    if (typeof record.choice !== 'string' || !Object.hasOwn(question.criteria, record.choice))
      throw new Error(`Invalid choice "${String(record.choice)}" for "${name}"`);
    const confidence = typeof record.confidence === 'number' ? clampUnit(record.confidence) : 1;
    const keys = Object.keys(question.criteria);
    const remainder = keys.length > 1 ? (1 - confidence) / (keys.length - 1) : 0;
    const probabilities: Record<string, number> = {};
    for (const key of keys) {
      probabilities[key] = key === record.choice ? confidence : remainder;
    }
    const answer: ChoiceAnswer = {
      type: 'choice',
      choice: record.choice,
      confidence,
      probabilities
    };
    return answer;
  }

  if (typeof record.score !== 'number' || record.score < 0 || record.score >= question.criteria.length)
    throw new Error(`Invalid score "${String(record.score)}" for "${name}"`);
  const confidence = typeof record.confidence === 'number' ? clampUnit(record.confidence) : 1;
  const answer: ScoreAnswer = {
    type: 'score',
    score: record.score,
    confidence,
    probabilities: { [String(Math.round(record.score))]: confidence }
  };
  return answer;
}

export class OpenAICompatDecisionProvider implements DecisionProvider {
  readonly name: string;
  readonly defaultModel: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly extraHeaders: Record<string, string>;
  private readonly fetchFn: FetchLike;

  constructor(config: OpenAICompatConfig) {
    if (!config.apiKey) throw new Error(`API key is required for the ${config.providerName ?? 'openai'} provider`);
    if (!config.model) throw new Error(`Model is required for the ${config.providerName ?? 'openai'} provider`);
    this.name = config.providerName ?? 'openai';
    this.defaultModel = config.model;
    this.apiKey = config.apiKey;
    this.baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, '');
    this.extraHeaders = config.headers ?? {};
    this.fetchFn = config.fetch ?? globalThis.fetch;
  }

  async decide<Q extends DecisionQuestions>(request: DecisionRequest<Q>): Promise<DecisionResult<Q>> {
    const started = performance.now();
    const model = request.model ?? this.defaultModel;
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const [key, question] of Object.entries(request.questions)) {
      properties[key] = buildQuestionSchema(question);
      required.push(key);
    }

    const url = `${this.baseUrl}/chat/completions`;
    const body = {
      model,
      temperature: 0,
      messages: [
        {
          role: 'system',
          content:
            'You are a structured decision model. Evaluate the provided state and answer every question strictly matching the JSON schema.'
        },
        {
          role: 'user',
          content: JSON.stringify({ state: request.state, questions: request.questions })
        }
      ],
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'idaa_decision',
          strict: true,
          schema: {
            type: 'object',
            properties,
            required,
            additionalProperties: false
          }
        }
      }
    };

    const response = await this.fetchFn(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
        ...this.extraHeaders
      },
      body: JSON.stringify(body),
      signal: request.signal
    });

    const raw = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (!response.ok || !raw) {
      throw new Error(
        `${this.name} request failed (${response.status}): ${raw ? JSON.stringify(raw) : response.statusText}`
      );
    }

    const choices = raw.choices as { message?: { content?: string } }[] | undefined;
    const content = choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new Error(`${this.name} response did not contain message content`);

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(content) as Record<string, unknown>;
    } catch {
      throw new Error(`${this.name} returned non-JSON content: ${content}`);
    }

    const normalized: Record<string, DecisionAnswer> = {};
    for (const [key, question] of Object.entries(request.questions)) {
      normalized[key] = parseAnswer(key, question, parsed[key]);
    }

    const rawUsage = raw.usage as Record<string, unknown> | undefined;
    const usage: DecisionUsage | undefined = rawUsage
      ? {
          inputTokens: typeof rawUsage.prompt_tokens === 'number' ? rawUsage.prompt_tokens : undefined,
          outputTokens: typeof rawUsage.completion_tokens === 'number' ? rawUsage.completion_tokens : undefined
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
