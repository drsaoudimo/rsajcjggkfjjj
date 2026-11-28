import { OpenRouterFreeModel } from '../types';
import {
  buildOpenRouterMessages,
  CURATED_FREE_MODELS,
  DEFAULT_OPENROUTER_MODEL,
  FALLBACK_FREE_MODEL_CHAIN,
  InferencePromptParams,
  mergeLiveOpenRouterFreeModels,
  ParsedOpenRouterAnswer,
  parseStructuredOpenRouterOutput,
} from '../utils/openRouterShared';

const STORAGE_KEY_API = 'openrouter_user_api_key_v1';
const STORAGE_KEY_MODEL = 'openrouter_selected_model_v1';
const STORAGE_KEY_FAILOVER = 'openrouter_auto_failover_v1';

export function getStoredOpenRouterKey(): string {
  try {
    return localStorage.getItem(STORAGE_KEY_API) ?? '';
  } catch {
    return '';
  }
}

export function setStoredOpenRouterKey(key: string): void {
  try {
    const trimmed = key.trim();
    if (trimmed) localStorage.setItem(STORAGE_KEY_API, trimmed);
    else localStorage.removeItem(STORAGE_KEY_API);
  } catch {
    // ignore storage errors
  }
}

export function getStoredSelectedModel(): string {
  try {
    return localStorage.getItem(STORAGE_KEY_MODEL) || DEFAULT_OPENROUTER_MODEL;
  } catch {
    return DEFAULT_OPENROUTER_MODEL;
  }
}

export function setStoredSelectedModel(modelId: string): void {
  try {
    localStorage.setItem(STORAGE_KEY_MODEL, modelId);
  } catch {
    // ignore storage errors
  }
}

export function getStoredAutoFailover(): boolean {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_FAILOVER);
    return raw === null ? true : raw === 'true';
  } catch {
    return true;
  }
}

export function setStoredAutoFailover(enabled: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY_FAILOVER, String(enabled));
  } catch {
    // ignore storage errors
  }
}

export async function checkServerOpenRouterStatus(): Promise<{
  serverKeyConfigured: boolean;
  defaultModel: string;
}> {
  try {
    const res = await fetch('/api/openrouter/status');
    if (!res.ok) return { serverKeyConfigured: false, defaultModel: DEFAULT_OPENROUTER_MODEL };
    const data = await res.json();
    return {
      serverKeyConfigured: Boolean(data?.serverKeyConfigured),
      defaultModel: data?.defaultModel || DEFAULT_OPENROUTER_MODEL,
    };
  } catch {
    return { serverKeyConfigured: false, defaultModel: DEFAULT_OPENROUTER_MODEL };
  }
}

let cachedLiveModels: OpenRouterFreeModel[] | null = null;

/**
 * Fetches ALL currently available free models directly from OpenRouter's public CORS catalog
 * (`https://openrouter.ai/api/v1/models`), falling back to server `/api/openrouter/models` and curated models.
 */
export async function fetchAllOpenRouterFreeModels(forceRefresh = false): Promise<{
  models: OpenRouterFreeModel[];
  isLiveCatalog: boolean;
}> {
  if (!forceRefresh && cachedLiveModels && cachedLiveModels.length > CURATED_FREE_MODELS.length) {
    return { models: cachedLiveModels, isLiveCatalog: true };
  }

  // 1) Try direct browser CORS fetch from OpenRouter public models API (works without API key!)
  try {
    const resp = await fetch('https://openrouter.ai/api/v1/models', {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (resp.ok) {
      const json = await resp.json();
      if (Array.isArray(json?.data) && json.data.length > 0) {
        const merged = mergeLiveOpenRouterFreeModels(json.data);
        cachedLiveModels = merged;
        return { models: merged, isLiveCatalog: true };
      }
    }
  } catch {
    // fall through to backend endpoint
  }

  // 2) Try backend endpoint `/api/openrouter/models`
  try {
    const resp = await fetch('/api/openrouter/models');
    if (resp.ok) {
      const json = await resp.json();
      if (Array.isArray(json?.models) && json.models.length > 0) {
        cachedLiveModels = json.models;
        return {
          models: json.models,
          isLiveCatalog: json.models.length > CURATED_FREE_MODELS.length,
        };
      }
    }
  } catch {
    // fall through to curated catalog
  }

  return { models: [...CURATED_FREE_MODELS], isLiveCatalog: false };
}

export interface OpenRouterClientResponse extends ParsedOpenRouterAnswer {
  modelUsed: string;
  latencyMs: number;
}

async function runDirectBrowserOpenRouterInference(params: {
  promptParams: InferencePromptParams;
  apiKey: string;
  model: string;
  autoFallback: boolean;
}): Promise<OpenRouterClientResponse> {
  const { promptParams, apiKey, model, autoFallback } = params;
  const candidateModels: string[] = [model || DEFAULT_OPENROUTER_MODEL];
  if (autoFallback) {
    for (const fb of FALLBACK_FREE_MODEL_CHAIN) {
      if (!candidateModels.includes(fb)) candidateModels.push(fb);
    }
  }

  const messages = buildOpenRouterMessages(promptParams);
  const t0 = performance.now();
  let lastErrorMsg = 'فشل الاتصال بخدمة OpenRouter.';

  for (let i = 0; i < candidateModels.length; i++) {
    const activeModel = candidateModels[i];
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 45000);

      const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey.trim()}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': typeof window !== 'undefined' ? window.location.origin : 'https://openrouter.ai',
          'X-Title': 'Direct Mathematical & Matrix Inference Engine',
        },
        body: JSON.stringify({
          model: activeModel,
          messages,
          temperature: 0.15,
          max_tokens: 4096,
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);

      const data: any = await response.json().catch(() => ({}));
      if (!response.ok || data?.error) {
        const status = Number(data?.error?.code) || response.status || 502;
        lastErrorMsg = data?.error?.message || `خطأ من OpenRouter (${status}) على النموذج ${activeModel}`;

        if (status === 401 || status === 403) {
          throw new Error('مفتاح OpenRouter API غير صالح أو منتهي الصلاحية. يرجى التحقق من المفتاح (sk-or-v1-...).');
        }
        if (autoFallback && i < candidateModels.length - 1 && (status === 429 || status === 404 || status === 408 || status >= 500)) {
          continue;
        }
        throw new Error(lastErrorMsg);
      }

      const choice = data?.choices?.[0];
      const msgObj = choice?.message ?? {};
      const rawText = typeof msgObj.content === 'string' ? msgObj.content : '';
      const rawReasoning =
        typeof msgObj.reasoning === 'string'
          ? msgObj.reasoning
          : typeof msgObj.reasoning_content === 'string'
          ? msgObj.reasoning_content
          : null;

      if (!rawText.trim() && !rawReasoning) {
        lastErrorMsg = `استجابة فارغة من النموذج ${activeModel}`;
        if (autoFallback && i < candidateModels.length - 1) continue;
        throw new Error(lastErrorMsg);
      }

      const parsed = parseStructuredOpenRouterOutput(rawText || rawReasoning || '', rawText ? rawReasoning : null);
      const actualModel = typeof data?.model === 'string' && data.model ? data.model : activeModel;

      return {
        ...parsed,
        modelUsed: actualModel,
        latencyMs: Math.round(performance.now() - t0),
      };
    } catch (err: any) {
      const msg = err?.message || String(err);
      if (msg.includes('غير صالح') || msg.includes('401')) {
        throw err;
      }
      lastErrorMsg = msg;
      if (autoFallback && i < candidateModels.length - 1) {
        continue;
      }
    }
  }

  throw new Error(lastErrorMsg);
}

/**
 * Executes single-shot high-efficiency inference on OpenRouter using either:
 * 1) User's browser OpenRouter key directly via CORS (`https://openrouter.ai/api/v1/chat/completions`), or
 * 2) Server-configured `OPENROUTER_API_KEY` via `/api/openrouter/infer`.
 */
export async function inferWithOpenRouter(params: {
  promptParams: InferencePromptParams;
  model: string;
  autoFallback: boolean;
  userApiKey?: string;
  serverKeyConfigured?: boolean;
}): Promise<OpenRouterClientResponse> {
  const cleanUserKey = (params.userApiKey ?? getStoredOpenRouterKey()).trim();

  // Prefer direct browser CORS call when user entered an API key in the browser
  if (cleanUserKey) {
    return runDirectBrowserOpenRouterInference({
      promptParams: params.promptParams,
      apiKey: cleanUserKey,
      model: params.model,
      autoFallback: params.autoFallback,
    });
  }

  // Otherwise use server-side `/api/openrouter/infer` if `OPENROUTER_API_KEY` is configured on server
  if (params.serverKeyConfigured) {
    const resp = await fetch('/api/openrouter/infer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...params.promptParams,
        model: params.model,
        autoFallback: params.autoFallback,
      }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data?.error || `تعذر إتمام الاستدلال عبر الخادم (${resp.status}).`);
    }
    return data as OpenRouterClientResponse;
  }

  throw new Error(
    'يرجى إدخال مفتاح OpenRouter API المجاني (sk-or-v1-...) من موقع openrouter.ai/keys لتفعيل الاستدلال عبر النماذج المجانية.'
  );
}
