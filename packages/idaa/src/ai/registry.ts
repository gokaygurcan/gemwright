import { CloudflareDecisionProvider } from './cloudflare';
import { OllamaDecisionProvider } from './ollama';
import { OpenAICompatDecisionProvider } from './openai-compat';
import type { DecisionProvider, DecisionQuestions, DecisionRequest, DecisionResult, FetchLike } from './types';
import { TypeSafeDecisionProvider } from './typesafe';

export type ProviderKind = 'cloudflare' | 'typesafe' | 'ollama' | 'openai' | 'openrouter';

export interface ProviderSelection {
  provider: ProviderKind;
  model?: string;
  cloudflareAccountId?: string;
  cloudflareApiToken?: string;
  typesafeApiKey?: string;
  typesafeBaseUrl?: string;
  ollamaBaseUrl?: string;
  openaiApiKey?: string;
  openaiBaseUrl?: string;
  fetch?: FetchLike;
}

export interface DecisionObserver {
  onRequest?: (provider: string, model: string, request: DecisionRequest) => void;
  onResponse?: (result: DecisionResult) => void;
  onError?: (provider: string, model: string, error: Error) => void;
}

export function createDecisionProvider(selection: ProviderSelection): DecisionProvider {
  switch (selection.provider) {
    case 'cloudflare':
      return new CloudflareDecisionProvider({
        accountId: selection.cloudflareAccountId ?? '',
        apiToken: selection.cloudflareApiToken ?? '',
        model: selection.model,
        fetch: selection.fetch
      });
    case 'typesafe':
      return new TypeSafeDecisionProvider({
        apiKey: selection.typesafeApiKey ?? '',
        model: selection.model,
        baseUrl: selection.typesafeBaseUrl,
        fetch: selection.fetch
      });
    case 'ollama':
      return new OllamaDecisionProvider({
        model: selection.model,
        baseUrl: selection.ollamaBaseUrl,
        fetch: selection.fetch
      });
    case 'openai':
      return new OpenAICompatDecisionProvider({
        providerName: 'openai',
        apiKey: selection.openaiApiKey ?? '',
        model: selection.model ?? 'gpt-4o-mini',
        baseUrl: selection.openaiBaseUrl ?? 'https://api.openai.com/v1',
        fetch: selection.fetch
      });
    case 'openrouter':
      return new OpenAICompatDecisionProvider({
        providerName: 'openrouter',
        apiKey: selection.openaiApiKey ?? '',
        model: selection.model ?? 'openai/gpt-4o-mini',
        baseUrl: selection.openaiBaseUrl ?? 'https://openrouter.ai/api/v1',
        headers: { 'X-Title': 'gemwright-idaa' },
        fetch: selection.fetch
      });
  }
}

export function observeDecisionProvider(provider: DecisionProvider, observer: DecisionObserver): DecisionProvider {
  return {
    name: provider.name,
    defaultModel: provider.defaultModel,
    async decide<Q extends DecisionQuestions>(request: DecisionRequest<Q>): Promise<DecisionResult<Q>> {
      const model = request.model ?? provider.defaultModel;
      observer.onRequest?.(provider.name, model, request);
      try {
        const result = await provider.decide(request);
        observer.onResponse?.(result);
        return result;
      } catch (error) {
        observer.onError?.(provider.name, model, error instanceof Error ? error : new Error(String(error)));
        throw error;
      }
    }
  };
}
