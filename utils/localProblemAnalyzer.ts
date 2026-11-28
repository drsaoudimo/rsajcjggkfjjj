import { ModelingInsights, ProblemType } from '../types';

/**
 * Normalizes Eastern Arabic-Indic (٠-٩) and Extended Arabic-Indic (۰-۹) digits to ASCII (0-9).
 */
export function normalizeDigits(input: string): string {
  return input
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

function extractTargetIntegerN(normalizedText: string): string | null {
  // Remove digit separators inside big numbers like 100,160,063 or 100_160_063 only when surrounded by digits
  const compactNums = normalizedText.replace(/(\d)[,_](\d)/g, '$1$2').replace(/(\d)[,_](\d)/g, '$1$2');

  // Priority 1: Explicit N = <digits>
  const explicitN = compactNums.match(/\bN\s*=\s*(\d{2,120})\b/i);
  if (explicitN) return explicitN[1];

  // Priority 2: Arabic/English factorization phrasing followed by a >=3-digit integer
  const contextual = compactNums.match(
    /(?:العدد|شبه\s*أولي|تحليل|تفكيك|عوامل|عامل|factor(?:ize)?|semiprime|composite)\D{0,35}?(\d{3,120})/i
  );
  if (contextual) return contextual[1];

  // Priority 3: Standalone large integer (>= 6 digits) when text is predominantly mathematical/factorization
  const allBigInts = [...compactNums.matchAll(/\b(\d{6,120})\b/g)].map((m) => m[1]);
  if (allBigInts.length > 0) {
    // Pick the longest integer mentioned
    allBigInts.sort((a, b) => b.length - a.length);
    return allBigInts[0];
  }

  // Priority 4: Pure integer input
  const trimmed = compactNums.trim();
  if (/^\d{2,120}$/.test(trimmed)) {
    return trimmed;
  }

  return null;
}

function computeDeterministic19DVector(text: string, problemType: ProblemType): number[] {
  const normalized = normalizeDigits(text);
  const nums = [...normalized.matchAll(/-?\d+(?:\.\d+)?/g)]
    .map((m) => Math.abs(Number(m[0])))
    .filter((n) => Number.isFinite(n));

  const vec: number[] = new Array<number>(19).fill(0);
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
    const slot = i % 19;
    vec[slot] = (vec[slot] + ((hash >>> 0) % 97)) % 1000;
  }

  // Inject numeric features cleanly when numbers appear in the prompt
  for (let i = 0; i < Math.min(nums.length, 19); i++) {
    const val = nums[i];
    const scaled = val > 1000 ? Math.round((Math.log10(val + 1) * 180) % 1000) : Math.round(val % 1000);
    vec[i] = (vec[i] + scaled) % 1000;
  }

  // Ensure non-zero vector norm for matrix solver stability
  if (!vec.some((v) => v !== 0)) {
    for (let i = 0; i < 19; i++) {
      vec[i] = ((i + 1) * 73 + problemType.length * 31) % 997;
    }
  }
  return vec;
}

/**
 * Instant (< 0.5 ms) deterministic problem classifier & structural analyzer.
 * Eliminates the redundant preliminary LLM roundtrip before mathematical computation.
 */
export function analyzeProblemLocally(problemText: string): {
  vector: number[];
  insights: ModelingInsights;
} {
  const normalized = normalizeDigits(problemText);
  const lower = normalized.toLowerCase();
  const extractedN = extractTargetIntegerN(normalized);

  // Count numbered items / explicit question marks to guide strict point-by-point answering
  const numberedMatches = normalized.match(/(?:^|\n)\s*(?:\d+[\.\-\)]|[أ-ي][\.\-\)]|أولاً|ثانياً|ثالثاً|رابعاً|خامساً)/g);
  const questionMarks = normalized.match(/[؟?]/g);
  const subQuestionsCount = Math.max(
    numberedMatches ? numberedMatches.length : 0,
    questionMarks ? questionMarks.length : 1
  );

  const asksForCode =
    lower.includes('كود') ||
    lower.includes('شيفرة') ||
    lower.includes('برمج') ||
    lower.includes('typescript') ||
    lower.includes('javascript') ||
    lower.includes('python') ||
    lower.includes('code') ||
    lower.includes('implement');

  const asksForProof =
    lower.includes('برهن') ||
    lower.includes('برهان') ||
    lower.includes('أثبت') ||
    lower.includes('إثبات') ||
    lower.includes('اشتق') ||
    lower.includes('prove') ||
    lower.includes('proof') ||
    lower.includes('derive');

  let problemType: ProblemType = 'DIRECT_MATH_PROOF';

  if (/^\d{2,120}$/.test(normalized.trim())) {
    problemType = 'INTEGER_FACTORIZATION';
  } else if (
    lower.includes('quadratic collision') ||
    lower.includes('تصادم تربيعي') ||
    lower.includes('تصادمات تربيعية') ||
    (lower.includes('a^2') && lower.includes('b^2')) ||
    lower.includes('gcd(a-b') ||
    lower.includes('zf-4') ||
    lower.includes('zf-12') ||
    lower.includes('zf-13')
  ) {
    problemType = 'QUADRATIC_COLLISION';
  } else if (lower.includes('pollard') || lower.includes('بولارد')) {
    problemType = 'POLLARD_RHO';
  } else if (lower.includes('fermat') || lower.includes('فيرما')) {
    problemType = 'FERMAT_FACTORIZATION';
  } else if (
    extractedN &&
    (lower.includes('تحليل') ||
      lower.includes('حلل') ||
      lower.includes('تفكيك') ||
      lower.includes('عوامل') ||
      lower.includes('أولي') ||
      lower.includes('شبه أولي') ||
      lower.includes('siqs') ||
      lower.includes('ecm') ||
      lower.includes('squfof') ||
      lower.includes('factor') ||
      lower.includes('semiprime') ||
      lower.includes('p×q') ||
      lower.includes('p*q') ||
      lower.includes('n=pq'))
  ) {
    problemType = 'INTEGER_FACTORIZATION';
  } else if (
    lower.includes('subset sum') ||
    lower.includes('مجموع جزئي') ||
    lower.includes('المجموع الجزئي')
  ) {
    problemType = 'SUBSET_SUM';
  } else if (
    lower.includes('مصفوفة') ||
    lower.includes('مصفوفي') ||
    lower.includes('شبيكة') ||
    lower.includes('ax=b') ||
    lower.includes('ax = b') ||
    lower.includes('lll') ||
    lower.includes('babai') ||
    lower.includes('matrix') ||
    lower.includes('lattice') ||
    lower.includes('eigen') ||
    lower.includes('قيم مفردة')
  ) {
    problemType = 'LINEAR_MATRIX';
  } else {
    // Default for general scientific, mathematical, algorithmic, logical, or physics questions:
    // Direct rigorous reasoning WITHOUT forcing artificial A1/SubsetSum matrix relaxation!
    problemType = 'DIRECT_MATH_PROOF';
  }

  // Extract concise domain concepts and mathematical symbols/variables
  const concepts: string[] = [];
  if (problemType === 'QUADRATIC_COLLISION') {
    concepts.push('التصادمات التربيعية الموجهة', 'البقايا التربيعية الموديولية', 'القاسم المشترك الأكبر GCD');
  } else if (
    problemType === 'INTEGER_FACTORIZATION' ||
    problemType === 'POLLARD_RHO' ||
    problemType === 'FERMAT_FACTORIZATION'
  ) {
    concepts.push('تحليل الأعداد الصحيحة الكبيرة', 'الاختبار الأولي الحتمي', 'التحقق من حاصل الضرب p × q = N');
  } else if (problemType === 'SUBSET_SUM') {
    concepts.push('مسألة المجموع الجزئي', 'الاسترخاء المستمر والتقريب الثنائي', 'تقليص الشبيكة LLL');
  } else if (problemType === 'LINEAR_MATRIX') {
    concepts.push('النمذجة الخطية المصفوفية', 'التحليل الطيفي للقيم المفردة', 'اختزال الأساس الشبيكي LLL');
  } else {
    concepts.push('الاستدلال الرياضي والعلمي المباشر', 'التقيد الصارم بمطلوب السؤال', 'البرهان والتحقق المنهجي');
  }
  if (asksForProof) concepts.push('البرهان الرياضي المتسلسل');
  if (asksForCode) concepts.push('التنفيذ الخوارزمي الدقيق');

  const symbolMatches = [...normalized.matchAll(/\b([A-Za-z][A-Za-z0-9_]{0,8})\b/g)].map((m) => m[1]);
  const uniqueVars = [...new Set(symbolMatches)].slice(0, 6);
  const variables =
    uniqueVars.length > 0
      ? uniqueVars
      : extractedN
      ? ['N', 'p', 'q']
      : ['x_1', 'x_2', 'x_3', 'x_4', 'x_5', 'x_6'];

  const requiresMatrixInference = problemType === 'LINEAR_MATRIX' || problemType === 'SUBSET_SUM';
  const vector = computeDeterministic19DVector(normalized, problemType);

  return {
    vector,
    insights: {
      concepts,
      variables,
      causality: 'تحليل حتمي مباشر لبنية السؤال ومعطياته العددية والرمزية',
      objectiveFunction:
        problemType === 'SUBSET_SUM'
          ? 'Subset Sum Exact / Approximate Minimization'
          : requiresMatrixInference
          ? 'Min ||A1 x - b||_2'
          : 'Canonical Question-Locked Mathematical Solution',
      problemType,
      extractedN,
      requiresMatrixInference,
      subQuestionsCount,
      asksForCode,
      asksForProof,
    },
  };
}
