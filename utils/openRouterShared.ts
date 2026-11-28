import {
  FreeModelCategory,
  ModelingInsights,
  OpenRouterFreeModel,
  ProblemType,
  SpectralAnalysisResult,
} from '../types';
import type { DirectFactorizationReport } from './factorizationSolvers';

export const DEFAULT_OPENROUTER_MODEL = 'openrouter/free';

export const CURATED_FREE_MODELS: readonly OpenRouterFreeModel[] = [
  {
    id: 'openrouter/free',
    name: 'OpenRouter Auto Free Router (تلقائي ذكي)',
    provider: 'OpenRouter',
    contextLength: 200000,
    category: 'router',
    badgeAr: 'موصى به · توجيه تلقائي',
    descriptionAr: 'يختار تلقائياً أسرع وأقوى نموذج مجاني متاح لحظياً دون تعطل حدود المعدل.',
    isCurated: true,
  },
  {
    id: 'deepseek/deepseek-r1:free',
    name: 'DeepSeek R1 (Free)',
    provider: 'DeepSeek',
    contextLength: 163840,
    category: 'reasoning',
    badgeAr: 'استدلال رياضي عميق',
    descriptionAr: 'متخصص في البراهين الرياضية المعقدة، نظرية الأعداد، والاستنتاج المنطقي المتسلسل.',
    isCurated: true,
  },
  {
    id: 'deepseek/deepseek-chat-v3-0324:free',
    name: 'DeepSeek V3 0324 (Free)',
    provider: 'DeepSeek',
    contextLength: 163840,
    category: 'math_code',
    badgeAr: 'دقيق وسريع',
    descriptionAr: 'توازن ممتاز بين سرعة الاستجابة والدقة العالية في الرياضيات والخوارزميات واللغة العربية.',
    isCurated: true,
  },
  {
    id: 'qwen/qwen3-235b-a22b:free',
    name: 'Qwen3 235B A22B (Free)',
    provider: 'Qwen',
    contextLength: 131072,
    category: 'reasoning',
    badgeAr: 'عملاق 235B MoE',
    descriptionAr: 'نموذج ضخم متعدد الخبراء للاستدلال العلمي الدقيق وصياغة الإجابات النموذجية بالعربية.',
    isCurated: true,
  },
  {
    id: 'qwen/qwen3-32b:free',
    name: 'Qwen3 32B (Free)',
    provider: 'Qwen',
    contextLength: 40960,
    category: 'reasoning',
    badgeAr: 'استدلال متوازن',
    descriptionAr: 'أداء قوي ومستقر في المسائل الجبرية والهندسية والتحليل الخوارزمي.',
    isCurated: true,
  },
  {
    id: 'qwen/qwq-32b:free',
    name: 'Qwen QwQ 32B (Free)',
    provider: 'Qwen',
    contextLength: 32768,
    category: 'reasoning',
    badgeAr: 'تفكير تحليلي',
    descriptionAr: 'مصمم خصيصاً لحل المسائل الرياضية والأولمبيادية خطوة بخطوة.',
    isCurated: true,
  },
  {
    id: 'qwen/qwen3-coder:free',
    name: 'Qwen3 Coder (Free)',
    provider: 'Qwen',
    contextLength: 262144,
    category: 'math_code',
    badgeAr: 'خوارزميات وكود',
    descriptionAr: 'مثالي للمسائل التي تتطلب تنفيذ شيفرات رياضية أو خوارزميات BigInt.',
    isCurated: true,
  },
  {
    id: 'google/gemini-2.0-flash-exp:free',
    name: 'Gemini 2.0 Flash Exp (Free)',
    provider: 'Google',
    contextLength: 1048576,
    category: 'general',
    badgeAr: 'فائق السرعة · 1M',
    descriptionAr: 'استجابة شبه فورية مع نافذة سياق مليون رمز والتزام ممتاز بهيكلة الإجابة.',
    isCurated: true,
  },
  {
    id: 'google/gemma-3-27b-it:free',
    name: 'Google Gemma 3 27B IT (Free)',
    provider: 'Google',
    contextLength: 131072,
    category: 'general',
    badgeAr: 'دقيق ومنظم',
    descriptionAr: 'نموذج مفتوح حديث من Google ممتاز في التنظيم الأكاديمي والوضوح.',
    isCurated: true,
  },
  {
    id: 'meta-llama/llama-3.3-70b-instruct:free',
    name: 'Llama 3.3 70B Instruct (Free)',
    provider: 'Meta',
    contextLength: 131072,
    category: 'general',
    badgeAr: 'التزام صارم بالسؤال',
    descriptionAr: 'قوي جداً في اتباع التعليمات الحرفية وعدم الخروج عن حدود السؤال المطروح.',
    isCurated: true,
  },
  {
    id: 'meta-llama/llama-4-maverick:free',
    name: 'Llama 4 Maverick (Free)',
    provider: 'Meta',
    contextLength: 131072,
    category: 'general',
    badgeAr: 'الجيل الرابع MoE',
    descriptionAr: 'إصدار حديث من Meta بسرعات عالية وقدرة تحليلية شاملة.',
    isCurated: true,
  },
  {
    id: 'meta-llama/llama-4-scout:free',
    name: 'Llama 4 Scout (Free)',
    provider: 'Meta',
    contextLength: 131072,
    category: 'general',
    badgeAr: 'خفيف وسريع',
    descriptionAr: 'مناسب للإجابات السريعة والملخصات العلمية المباشرة.',
    isCurated: true,
  },
  {
    id: 'mistralai/mistral-small-3.1-24b-instruct:free',
    name: 'Mistral Small 3.1 24B (Free)',
    provider: 'Mistral',
    contextLength: 128000,
    category: 'general',
    badgeAr: 'كفاءة عالية',
    descriptionAr: 'استجابة سريعة ودقيقة مع صياغة علمية موجزة خالية من الحشو.',
    isCurated: true,
  },
  {
    id: 'nvidia/llama-3.1-nemotron-ultra-253b-v1:free',
    name: 'NVIDIA Nemotron Ultra 253B (Free)',
    provider: 'NVIDIA',
    contextLength: 131072,
    category: 'reasoning',
    badgeAr: 'استدلال 253B',
    descriptionAr: 'معزّز بالتعلم التعزيزي لدقة الاستدلال العلمي والرياضي المتقدم.',
    isCurated: true,
  },
  {
    id: 'microsoft/mai-ds-r1:free',
    name: 'Microsoft MAI-DS-R1 (Free)',
    provider: 'Microsoft',
    contextLength: 163840,
    category: 'reasoning',
    badgeAr: 'استدلال معزز',
    descriptionAr: 'نسخة Microsoft المحسنة من R1 للاستدلال الدقيق وتقليل الهلوسة.',
    isCurated: true,
  },
  {
    id: 'tngtech/deepseek-r1t-chimera:free',
    name: 'DeepSeek R1T Chimera (Free)',
    provider: 'TNG',
    contextLength: 163840,
    category: 'reasoning',
    badgeAr: 'استدلال هجين سريع',
    descriptionAr: 'يدمج عمق R1 مع سرعة V3 لتقليل زمن الانتظار مع الحفاظ على دقة البرهان.',
    isCurated: true,
  },
  {
    id: 'moonshotai/kimi-k2:free',
    name: 'Moonshot Kimi K2 (Free)',
    provider: 'Moonshot',
    contextLength: 131072,
    category: 'math_code',
    badgeAr: 'تحليل وبرمجة',
    descriptionAr: 'قوي في مسائل الخوارزميات والرياضيات المتقطعة وهيكلة الإجابات.',
    isCurated: true,
  },
];

export const FALLBACK_FREE_MODEL_CHAIN: readonly string[] = [
  'openrouter/free',
  'deepseek/deepseek-chat-v3-0324:free',
  'meta-llama/llama-3.3-70b-instruct:free',
  'qwen/qwen3-235b-a22b:free',
  'google/gemini-2.0-flash-exp:free',
  'mistralai/mistral-small-3.1-24b-instruct:free',
];

function classifyDynamicFreeModel(id: string, name: string): {
  category: FreeModelCategory;
  badgeAr: string;
} {
  const lower = `${id} ${name}`.toLowerCase();
  if (id === 'openrouter/free') {
    return { category: 'router', badgeAr: 'موصى به · توجيه تلقائي' };
  }
  if (
    lower.includes('r1') ||
    lower.includes('qwq') ||
    lower.includes('thinking') ||
    lower.includes('reason') ||
    lower.includes('nemotron') ||
    lower.includes('qwen3-235b') ||
    lower.includes('o1') ||
    lower.includes('olympic')
  ) {
    return { category: 'reasoning', badgeAr: 'استدلال عميق' };
  }
  if (lower.includes('coder') || lower.includes('code') || lower.includes('math') || lower.includes('deepseek-chat')) {
    return { category: 'math_code', badgeAr: 'رياضيات وبرمجة' };
  }
  return { category: 'general', badgeAr: 'نموذج مجاني حي' };
}

/**
 * Filters ALL free models from OpenRouter's `/api/v1/models` response and merges them
 * with curated metadata so every free model on OpenRouter is selectable in the UI.
 */
export function mergeLiveOpenRouterFreeModels(rawModels: any[]): OpenRouterFreeModel[] {
  const curatedMap = new Map<string, OpenRouterFreeModel>();
  for (const m of CURATED_FREE_MODELS) {
    curatedMap.set(m.id, m);
  }

  const merged = new Map<string, OpenRouterFreeModel>();
  // Always put Auto Free Router first
  merged.set(CURATED_FREE_MODELS[0].id, CURATED_FREE_MODELS[0]);

  if (Array.isArray(rawModels)) {
    for (const raw of rawModels) {
      if (!raw || typeof raw.id !== 'string') continue;
      const id: string = raw.id;
      const promptPrice = String(raw?.pricing?.prompt ?? '');
      const completionPrice = String(raw?.pricing?.completion ?? '');
      const isZeroPriced =
        (promptPrice === '0' || promptPrice === '0.0' || Number(promptPrice) === 0) &&
        promptPrice !== '' &&
        (completionPrice === '0' || completionPrice === '0.0' || Number(completionPrice) === 0) &&
        completionPrice !== '';
      const isFreeModel = id === 'openrouter/free' || id.endsWith(':free') || isZeroPriced;
      if (!isFreeModel) continue;

      const existingCurated = curatedMap.get(id);
      if (existingCurated) {
        merged.set(id, {
          ...existingCurated,
          contextLength: Number(raw.context_length) || existingCurated.contextLength,
        });
        continue;
      }

      const providerRaw = id.includes('/') ? id.split('/')[0] : 'OpenRouter';
      const provider = providerRaw.charAt(0).toUpperCase() + providerRaw.slice(1);
      const displayName = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id;
      const { category, badgeAr } = classifyDynamicFreeModel(id, displayName);
      const descSnippet =
        typeof raw.description === 'string' && raw.description.trim()
          ? raw.description.trim().slice(0, 140)
          : `نموذج مجاني متاح عبر OpenRouter (${provider}).`;

      merged.set(id, {
        id,
        name: displayName,
        provider,
        contextLength: Number(raw.context_length) || 32768,
        category,
        badgeAr,
        descriptionAr: descSnippet,
        isCurated: false,
      });
    }
  }

  // Ensure curated models remain available if live list was empty or partial
  if (merged.size < 8) {
    for (const m of CURATED_FREE_MODELS) {
      if (!merged.has(m.id)) merged.set(m.id, m);
    }
  }

  // Sort: Router first -> Curated models -> Remaining live free models alphabetically
  return [...merged.values()].sort((a, b) => {
    if (a.id === 'openrouter/free') return -1;
    if (b.id === 'openrouter/free') return 1;
    if (Boolean(a.isCurated) !== Boolean(b.isCurated)) {
      return a.isCurated ? -1 : 1;
    }
    return a.name.localeCompare(b.name);
  });
}

export interface InferencePromptParams {
  originalProblem: string;
  mode: 'DIRECT_FACTORIZATION' | 'DIRECT_MATH' | 'MATRIX';
  problemType: ProblemType;
  insights: ModelingInsights;
  vectorX?: number[];
  spectral?: Partial<SpectralAnalysisResult>;
  subsetDetails?: {
    isSubsetSum: boolean;
    foundSubset: string[];
    target: string;
    residual: string;
    status: 'SAT' | 'UNSAT' | 'APPROX';
  };
  directFactorization?: DirectFactorizationReport;
}

/**
 * Builds high-efficiency, strictly question-locked messages for OpenRouter models.
 * Enforces clean separation between:
 *  1. `<<<CANONICAL_ANSWER>>>`: Strict, exemplary, exam-grade answer restricted 100% to what was asked.
 *  2. `<<<EXPLANATION>>>`: Dedicated section for step-by-step derivation, proof, intuition, and verification.
 */
export function buildOpenRouterMessages(params: InferencePromptParams): Array<{
  role: 'system' | 'user';
  content: string;
}> {
  const {
    originalProblem,
    mode,
    problemType,
    insights,
    vectorX = [],
    spectral,
    subsetDetails,
    directFactorization,
  } = params;

  const systemPrompt = `أنت خبير استدلال رياضي وعلمي دقيق. مهمتك تقديم إجابة نموذجية عالية الكفاءة والدقة مع فصل صارم بين **الإجابة النموذجية المباشرة** و**قسم الشرح التفصيلي**.

القواعد الصارمة التي لا يجوز مخالفتها مطلقاً:
1. **التقيد التام بالسؤال في قسم الإجابة النموذجية**:
   - أجب حصراً عمّا طلبه السائل دون زيادة أو نقصان، ودون مقدمات إنشائية ("بالتأكيد"، "يسعدني مساعدتك"...) ودون إقحام مواضيع لم يطلبها السؤال (ممنوع ذكر مصفوفة A1 أو Subset Sum أو LLL إلا إذا سأل المستخدم عنها صراحة).
   - إذا تضمن السؤال عدة فقرات أو بنود مرقمة، أجب عنها بنفس الترقيم والترتيب بدقة متناهية.
   - إذا أرفقت لك نتائج حسابية حتمية مُحققة (مثل عوامل أولية p, q أو تصادم تربيعي أو قيم طيفية)، اعتمدها كحقائق رياضية ثابتة لا يجوز تحريف أرقامها.
2. **حصر الشرح والتفصيل داخل قسم الشرح فقط**:
   - ضع خطوات الاستنتاج، البراهين الرياضية، التفسير المنهجي، الجداول المقارنة، أو الشيفرة البرمجية داخل قسم الشرح المستقل حصراً.
3. **التنسيق الإلزامي للمخرجات (استخدم هذه الفواصل الثلاثة حرفياً كما هي)**:
<<<SUMMARY>>>
سطر واحد مكثف يعلن النتيجة النهائية الحاسمة للسؤال.
<<<CANONICAL_ANSWER>>>
الإجابة النموذجية المباشرة المتقيدة حرفياً بنص السؤال ومطلوبه فقط (واضحة، مركزة، مكتملة الأركان، ومنسقة بـ Markdown نظيف).
<<<EXPLANATION>>>
الشرح التفصيلي والمنهجي خطوة بخطوة (البرهان أو طريقة الحل، التحقق من الصحة، وأي جداول أو كود برمجي داعم بصيغة Markdown ومعادلات $...$ أو $$...$$).`;

  let verifiedDataBlock = '';

  if (mode === 'DIRECT_FACTORIZATION' && directFactorization) {
    const g = directFactorization.primaryGuided;
    const rho = directFactorization.primaryPollardRho;
    const qs = directFactorization.primaryQuadraticSieve;
    const master = directFactorization.masterEngineSummary;

    const benchLines =
      directFactorization.benchmarks.length > 0
        ? `\nنتائج المقارنة الإضافية المحسوبة:\n` +
          directFactorization.benchmarks
            .slice(0, 4)
            .map(
              (b) =>
                `- N=${b.n} (${b.p} × ${b.q}): Guided=${b.guided.elapsedMs}ms (eval=${b.guided.ops.candidatesEvaluated}) | PollardRho=${b.pollardRho.elapsedMs}ms | SIQS=${b.quadraticSieve.elapsedMs}ms`
            )
            .join('\n')
        : '';

    verifiedDataBlock = `
[نتائج تنفيذية حتمية مُحققة محلياً عبر محرك BigInt + Wasm SIMD — التزم بهذه الأرقام حرفياً]:
- العدد المدخل: N = ${directFactorization.primaryN} (${master ? `${master.digits} خانة / ${master.bits} بت` : ''})
- حالة الأولية: ${master?.isPrime ? 'عدد أولي (Prime)' : 'عدد مركب (Composite)'}
- العوامل الأولية المحققة: ${
      master && master.factors.length > 0
        ? master.factors.map((f) => (f.exponent > 1 ? `${f.prime}^${f.exponent}` : f.prime)).join(' × ')
        : `${g.p} × ${g.q}`
    }
- تقسيم العاملين غير التافهين: p = ${g.p}, q = ${g.q} (التحقق p × q = N: ${g.verifiedProduct})
- التصادم التربيعي المحقق: a = ${g.a}, b = ${g.b}, k = ${g.k}, gcd(a - b, N) = ${g.gcdValue} (تحقق a² ≡ b² mod N: ${g.verifiedSquareCongruence})
${master?.eulerTotientPhi ? `- دالة أويلر φ(N) = ${master.eulerTotientPhi}\n- دالة كارمايكل λ(N) = ${master.carmichaelLambda}` : ''}
- المحرك الفائز وزمن الحل: ${master?.winningEngine ?? g.algorithm} خلال ${master?.elapsedMs ?? g.elapsedMs} ms
- مقارنة الخوارزميات على N:
  * Modular-Guided Collision: ${g.elapsedMs} ms (مرشحون=${g.ops.candidatesEvaluated}, GCD=${g.ops.gcds})
  * Pollard's Rho (Brent): ${rho.elapsedMs} ms (${rho.notes})
  * SIQS / HGS (Wasm SIMD): ${qs.elapsedMs} ms (${qs.notes})${benchLines}
`;
  } else if (mode === 'MATRIX') {
    verifiedDataBlock = `
[بيانات النمذجة المصفوفية المحسوبة محلياً — استخدمها فقط بقدر ارتباطها بالسؤال]:
- نوع النمذجة: ${problemType}
- الحل الثنائي المستقر X: [${vectorX.join(', ')}]
- التحليل الطيفي: عدد الحالة = ${spectral?.conditionNumber?.toFixed(3) ?? 'N/A'}، بعد اختزال LLL = ${spectral?.lllConditionNumber?.toFixed(3) ?? 'N/A'}، اتجاهات صلبة = ${spectral?.stiffDirections ?? 0}، اتجاهات مرنة = ${spectral?.sloppyDirections ?? 0}
${
  subsetDetails?.isSubsetSum
    ? `- نتيجة المجموع الجزئي: الحالة=${subsetDetails.status}, الهدف=${subsetDetails.target}, المتبقي=${subsetDetails.residual}, العناصر=[${subsetDetails.foundSubset.join(', ')}]`
    : ''
}`;
  }

  const constraintHints: string[] = [];
  if ((insights.subQuestionsCount ?? 1) > 1) {
    constraintHints.push(
      `- يحتوي السؤال على عدة مطالب/فقرات؛ رقّم الإجابة النموذجية بنفس تسلسل مطالب السؤال دون إغفال أي مطلب.`
    );
  }
  if (!insights.asksForCode) {
    constraintHints.push(`- لا تضع شيفرة برمجية في قسم الإجابة النموذجية ما لم يطلبها السؤال صراحة (يمكن إيرادها في قسم الشرح عند الحاجة فقط).`);
  }

  const userContent = `السؤال المطروح:
"""
${originalProblem}
"""
${verifiedDataBlock}
${constraintHints.length > 0 ? `\nضوابط التقيد بالسؤال:\n${constraintHints.join('\n')}\n` : ''}
تذكّر الالتزام الحرفي بالفواصل الثلاثة:
<<<SUMMARY>>>
<<<CANONICAL_ANSWER>>>
<<<EXPLANATION>>>`;

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userContent },
  ];
}

export interface ParsedOpenRouterAnswer {
  summary: string;
  canonicalAnswer: string;
  explanation: string;
  reasoningTrace?: string;
}

/**
 * Parses OpenRouter completion text cleanly across reasoning models (`<think>...</think>`)
 * and standard instruct models into `{ summary, canonicalAnswer, explanation, reasoningTrace }`.
 */
export function parseStructuredOpenRouterOutput(
  rawContent: string,
  apiReasoning?: string | null
): ParsedOpenRouterAnswer {
  let content = String(rawContent ?? '').trim();
  const thinkBlocks: string[] = [];

  if (typeof apiReasoning === 'string' && apiReasoning.trim()) {
    thinkBlocks.push(apiReasoning.trim());
  }

  // Extract inline <think>...</think> blocks emitted by R1 / QwQ models
  content = content.replace(/<think>([\s\S]*?)<\/think>/gi, (_match, inner) => {
    if (inner && inner.trim()) thinkBlocks.push(inner.trim());
    return '';
  }).trim();

  // Handle unclosed <think> if model hit max_tokens mid-thought (rare safeguard)
  if (content.startsWith('<think>') && !content.includes('</think>')) {
    content = content.replace(/^<think>/i, '').trim();
  }

  let summary = '';
  let canonicalAnswer = '';
  let explanation = '';

  const hasCanonicalMarker = content.includes('<<<CANONICAL_ANSWER>>>');
  const hasExplanationMarker = content.includes('<<<EXPLANATION>>>');

  if (hasCanonicalMarker || hasExplanationMarker) {
    const sumMatch = content.match(/<<<SUMMARY>>>([\s\S]*?)(?=<<<CANONICAL_ANSWER>>>|<<<EXPLANATION>>>|$)/);
    const canMatch = content.match(/<<<CANONICAL_ANSWER>>>([\s\S]*?)(?=<<<EXPLANATION>>>|$)/);
    const expMatch = content.match(/<<<EXPLANATION>>>([\s\S]*)$/);

    summary = (sumMatch?.[1] ?? '').trim();
    canonicalAnswer = (canMatch?.[1] ?? '').trim();
    explanation = (expMatch?.[1] ?? '').trim();
  } else {
    // Graceful fallback if a model used Arabic Markdown headings instead of markers
    const splitHeading = content.search(
      /(?:^|\n)#{1,3}\s*(?:قسم الشرح|الشرح التفصيلي|الشرح والبرهان|التفسير التفصيلي|الشرح)/
    );
    if (splitHeading > 0) {
      canonicalAnswer = content.slice(0, splitHeading).trim();
      explanation = content.slice(splitHeading).trim();
    } else {
      // Split first concise paragraph(s) vs detailed remainder if long
      const paragraphs = content.split(/\n{2,}/).filter((p) => p.trim());
      if (paragraphs.length >= 3) {
        canonicalAnswer = paragraphs.slice(0, 2).join('\n\n').trim();
        explanation = paragraphs.slice(2).join('\n\n').trim();
      } else {
        canonicalAnswer = content;
        explanation = '';
      }
    }
  }

  // Clean stray heading markers inside summary
  if (!summary) {
    const firstLine = canonicalAnswer
      .split('\n')
      .map((l) => l.replace(/^#+\s*/, '').trim())
      .find((l) => l.length > 4);
    summary = firstLine ? (firstLine.length > 180 ? `${firstLine.slice(0, 177)}...` : firstLine) : 'تم استخلاص الإجابة النموذجية بنجاح.';
  } else {
    summary = summary.replace(/\n+/g, ' ').trim();
  }

  if (!canonicalAnswer && explanation) {
    canonicalAnswer = summary;
  }

  return {
    summary,
    canonicalAnswer: canonicalAnswer || summary,
    explanation,
    reasoningTrace: thinkBlocks.length > 0 ? thinkBlocks.join('\n\n---\n\n') : undefined,
  };
}
