import { OpenRouterFreeModel } from '../types.ts';
import {
  buildOpenRouterMessages,
  CURATED_FREE_MODELS,
  DEFAULT_OPENROUTER_MODEL,
  FALLBACK_FREE_MODEL_CHAIN,
  InferencePromptParams,
  mergeLiveOpenRouterFreeModels,
  ParsedOpenRouterAnswer,
  parseStructuredOpenRouterOutput,
} from '../utils/openRouterShared.ts';

export class OpenRouterApiError extends Error {
  status: number;
  constructor(message: string, status: number = 500) {
    super(message);
    this.name = 'OpenRouterApiError';
    this.status = status;
  }
}

export function isServerOpenRouterKeyConfigured(): boolean {
  const key = process.env.OPENROUTER_API_KEY;
  return Boolean(key && key.trim() && key !== 'PLACEHOLDER_API_KEY');
}

let cachedServerFreeModels: { at: number; models: OpenRouterFreeModel[] } | null = null;

export async function fetchOpenRouterFreeModelsServer(): Promise<OpenRouterFreeModel[]> {
  if (cachedServerFreeModels && Date.now() - cachedServerFreeModels.at < 5 * 60 * 1000) {
    return cachedServerFreeModels.models;
  }
  try {
    const resp = await fetch('https://openrouter.ai/api/v1/models', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) {
      return [...CURATED_FREE_MODELS];
    }
    const json: any = await resp.json();
    const models = mergeLiveOpenRouterFreeModels(json?.data ?? []);
    cachedServerFreeModels = { at: Date.now(), models };
    return models;
  } catch {
    return [...CURATED_FREE_MODELS];
  }
}

export interface OpenRouterInferenceResult extends ParsedOpenRouterAnswer {
  modelUsed: string;
  latencyMs: number;
}

export async function runOpenRouterInferenceServer(params: {
  promptParams: InferencePromptParams;
  model?: string;
  autoFallback?: boolean;
  clientApiKey?: string;
}): Promise<OpenRouterInferenceResult> {
  const apiKey = (params.clientApiKey?.trim() || process.env.OPENROUTER_API_KEY?.trim() || '');
  if (!apiKey || apiKey === 'PLACEHOLDER_API_KEY') {
    throw new OpenRouterApiError(
      'لم يتم ضبط مفتاح OPENROUTER_API_KEY. أدخل مفتاح OpenRouter المجاني في خانة الإعدادات أو في ملف .env.',
      401
    );
  }

  const requestedModel = params.model?.trim() || DEFAULT_OPENROUTER_MODEL;
  const autoFallback = params.autoFallback ?? true;

  const candidateModels: string[] = [requestedModel];
  if (autoFallback) {
    for (const fb of FALLBACK_FREE_MODEL_CHAIN) {
      if (!candidateModels.includes(fb)) candidateModels.push(fb);
    }
  }

  const messages = buildOpenRouterMessages(params.promptParams);
  const t0 = performance.now();
  let lastError: OpenRouterApiError | null = null;

  for (let i = 0; i < candidateModels.length; i++) {
    const activeModel = candidateModels[i];
    try {
      const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': 'https://openrouter.ai',
          'X-Title': 'Direct Mathematical & Scientific Inference Engine',
        },
        body: JSON.stringify({
          model: activeModel,
          messages,
          temperature: 0.15,
          max_tokens: 4096,
        }),
        signal: AbortSignal.timeout(45000),
      });

      const data: any = await response.json().catch(() => ({}));

      if (!response.ok || data?.error) {
        const status = Number(data?.error?.code) || response.status || 502;
        const msg = data?.error?.message || `OpenRouter error (${status}) on ${activeModel}`;
        lastError = new OpenRouterApiError(msg, status);

        // Retry next free model on rate-limit, provider overload, or unavailable model
        if (autoFallback && (status === 429 || status === 404 || status === 408 || status >= 500)) {
          continue;
        }
        throw lastError;
      }

      const choice = data?.choices?.[0];
      const messageObj = choice?.message ?? {};
      const rawText = typeof messageObj.content === 'string' ? messageObj.content : '';
      const rawReasoning =
        typeof messageObj.reasoning === 'string'
          ? messageObj.reasoning
          : typeof messageObj.reasoning_content === 'string'
          ? messageObj.reasoning_content
          : null;

      if (!rawText.trim() && !rawReasoning) {
        lastError = new OpenRouterApiError(`استجابة فارغة من النموذج ${activeModel}`, 502);
        if (autoFallback) continue;
        throw lastError;
      }

      const parsed = parseStructuredOpenRouterOutput(rawText || rawReasoning || '', rawText ? rawReasoning : null);
      const actualModel: string = typeof data?.model === 'string' && data.model ? data.model : activeModel;

      return {
        ...parsed,
        modelUsed: actualModel,
        latencyMs: Math.round(performance.now() - t0),
      };
    } catch (err: any) {
      if (err instanceof OpenRouterApiError) {
        lastError = err;
        if (err.status === 401 || err.status === 403) throw err;
        if (autoFallback && i < candidateModels.length - 1) continue;
        throw err;
      }
      lastError = new OpenRouterApiError(err?.message || 'تعذر الاتصال بخدمة OpenRouter.', 502);
      if (autoFallback && i < candidateModels.length - 1) continue;
    }
  }

  throw lastError ?? new OpenRouterApiError('فشلت جميع محاولات الاستدلال عبر النماذج المجانية.', 502);
}
