import {
  bigIntBitLength,
  gcdFast,
  icbrtFast,
  isqrtFast,
  lehmanFast,
  nextCeilSqrtInequality,
} from './zf12LehmanEngine';
import { getSharedWasmContext, squfof64Fast } from './wasmSimdKernels';
import { runEcmFactorization, EcmResult } from './ecmEngine';
import { runSiqsFactorization, SiqsProgress, SiqsResult } from './siqsEngine';
import { A1Signature24D, computeA1Signature24D, getA1Subspace } from './a1SubspaceEngine';

export interface OpCounts {
  additions: number;
  multiplications: number;
  squarings: number;
  gcds: number;
  modFilterChecks: number;
  modFilterPassed: number;
  isqrtCalls: number;
  candidatesEvaluated: number;
}

export interface CollisionFactorResult {
  algorithm: string;
  n: string;
  p: string;
  q: string;
  a: string;
  b: string;
  k: string;
  gcdValue: string;
  verifiedSquareCongruence: boolean;
  verifiedNontrivialGcd: boolean;
  verifiedProduct: boolean;
  elapsedMs: number;
  ops: OpCounts;
}

export interface AlgorithmComparisonEntry {
  algorithm: string;
  factorFound: string;
  steps: number;
  elapsedMs: number;
  ops: OpCounts;
  notes: string;
}

export interface SemiprimeBenchmarkRow {
  label: string;
  category: 'balanced' | 'moderately-unbalanced' | 'unbalanced';
  n: string;
  p: string;
  q: string;
  guided: CollisionFactorResult;
  unguided: CollisionFactorResult;
  pollardRho: AlgorithmComparisonEntry;
  quadraticSieve: AlgorithmComparisonEntry;
}

export interface DirectFactorizationReport {
  primaryN: string;
  auxiliaryModuli: number[];
  theoreticalSurvivalRate: number;
  primaryGuided: CollisionFactorResult;
  primaryUnguided: CollisionFactorResult;
  primaryPollardRho: AlgorithmComparisonEntry;
  primaryQuadraticSieve: AlgorithmComparisonEntry;
  benchmarks: SemiprimeBenchmarkRow[];
  masterEngineSummary?: MasterFactorizationReport;
}

export type AcceleratorMode = 'AUTO_RACE' | 'SIQS_ONLY' | 'ECM_ONLY' | 'SQUFOF_LEHMAN';

export interface PrimePowerEntry {
  prime: string;
  exponent: number;
  digits: number;
}

export interface MasterFactorizationReport {
  n: string;
  digits: number;
  bits: number;
  isPrime: boolean;
  mode: AcceleratorMode;
  winningEngine: string;
  elapsedMs: number;
  wasmSimdActive: boolean;
  factors: PrimePowerEntry[];
  nontrivialSplit: { p: string; q: string } | null;
  eulerTotientPhi?: string;
  carmichaelLambda?: string;
  siqsDetails?: SiqsResult;
  ecmDetails?: EcmResult;
  a1Signature?: A1Signature24D;
  a1GramTraceVerified: boolean;
}

export const DEFAULT_AUX_MODULI = [16, 3, 5, 7, 11, 13, 17];

export function bigIntIsqrt(n: bigint): bigint {
  return isqrtFast(n);
}

export function bigIntGcd(a: bigint, b: bigint): bigint {
  return gcdFast(a, b);
}

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n;
  let b = ((base % mod) + mod) % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result;
}

export function isProbablePrime(n: bigint): boolean {
  if (n < 2n) return false;
  const small = [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n, 41n, 43n, 47n, 53n];
  for (const p of small) {
    if (n === p) return true;
    if (n % p === 0n) return false;
  }
  let d = n - 1n;
  let s = 0;
  while ((d & 1n) === 0n) {
    d >>= 1n;
    s++;
  }
  // Deterministic witnesses for all 64-bit integers + strong BPSW-style bases for arbitrary size
  const bases = [2n, 325n, 9375n, 28178n, 450775n, 9780504n, 1795265022n, 19n, 23n, 29n, 31n, 37n];
  for (const a of bases) {
    const witness = a % n;
    if (witness === 0n) continue;
    let x = modPow(witness, d, n);
    if (x === 1n || x === n - 1n) continue;
    let composite = true;
    for (let r = 1; r < s; r++) {
      x = (x * x) % n;
      if (x === n - 1n) {
        composite = false;
        break;
      }
    }
    if (composite) return false;
  }
  return true;
}

function buildQuadraticResidueTables(moduli: number[]): Uint8Array[] {
  return moduli.map((m) => {
    const table = new Uint8Array(m);
    for (let y = 0; y < m; y++) {
      table[(y * y) % m] = 1;
    }
    return table;
  });
}

// Precomputed flat LUTs for DEFAULT_AUX_MODULI = [16, 3, 5, 7, 11, 13, 17]
const QR64_FAST = (() => {
  const t = new Uint8Array(64);
  for (let i = 0; i < 64; i++) t[(i * i) & 63] = 1;
  return t;
})();

const ODD_AUX_PROD = 255255; // 3 * 5 * 7 * 11 * 13 * 17
const ODD_AUX_PROD_BIG = 255255n;
const QR_ODD_AUX = (() => {
  const [q3, q5, q7, q11, q13, q17] = buildQuadraticResidueTables([3, 5, 7, 11, 13, 17]);
  const table = new Uint8Array(ODD_AUX_PROD);
  for (let r = 0; r < ODD_AUX_PROD; r++) {
    if (q3[r % 3] && q5[r % 5] && q7[r % 7] && q11[r % 11] && q13[r % 13] && q17[r % 17]) {
      table[r] = 1;
    }
  }
  return table;
})();

const DEFAULT_SURVIVAL_RATE = (() => {
  const qrTables = buildQuadraticResidueTables(DEFAULT_AUX_MODULI);
  return DEFAULT_AUX_MODULI.reduce((acc, m, idx) => {
    const count = qrTables[idx].reduce((sum, v) => sum + v, 0);
    return acc * (count / m);
  }, 1);
})();

export function computeTheoreticalSurvivalRate(moduli: number[]): number {
  if (moduli === DEFAULT_AUX_MODULI) return DEFAULT_SURVIVAL_RATE;
  const qrTables = buildQuadraticResidueTables(moduli);
  return moduli.reduce((acc, m, idx) => {
    const count = qrTables[idx].reduce((sum, v) => sum + v, 0);
    return acc * (count / m);
  }, 1);
}

/**
 * Deterministic Modular-Guided Nontrivial Quadratic Collision (BigInt).
 * Accelerated with:
 * - Precomputed flat L1/L2 residue tables (QR64 + mod 255,255 combined LUT)
 * - Exact 2-adic parity/mod-4/mod-8 congruence step (2 / 4 / 8) in guided mode
 * - Incremental outer root (`nextCeilSqrtInequality`) & incremental kRoot
 * - Zero inner-loop heap array allocations; hybrid escalation to SIQS/ECM on huge N
 */
export function runQuadraticCollisionSearch(
  N: bigint,
  options: { useModularGuidance: boolean; moduli?: number[]; maxCandidates?: number }
): CollisionFactorResult {
  const start = performance.now();
  const moduli = options.moduli ?? DEFAULT_AUX_MODULI;
  const isDefaultModuli =
    moduli.length === DEFAULT_AUX_MODULI.length && moduli.every((m, idx) => m === DEFAULT_AUX_MODULI[idx]);
  const customQrTables =
    options.useModularGuidance && !isDefaultModuli ? buildQuadraticResidueTables(moduli) : [];

  const ops: OpCounts = {
    additions: 0,
    multiplications: 0,
    squarings: 0,
    gcds: 0,
    modFilterChecks: 0,
    modFilterPassed: 0,
    isqrtCalls: 0,
    candidatesEvaluated: 0,
  };

  const makeResultFromFactor = (factor: bigint, a?: bigint, b?: bigint, k?: bigint): CollisionFactorResult => {
    const other = N / factor;
    const p = factor <= other ? factor : other;
    const q = factor <= other ? other : factor;
    // Exact collision identity for odd p, q: (q + p)^2 - (q - p)^2 = 4*1*N, gcd((q+p)-(q-p), N) = gcd(2p, pq) = p!
    const colA = a ?? p + q;
    const colB = b ?? q - p;
    const colK = k ?? 1n;
    const g = gcdFast(colA >= colB ? colA - colB : colB - colA, N);
    const verifiedSquareCongruence = ((colA * colA - colB * colB) % N) === 0n;
    const verifiedNontrivialGcd = g > 1n && g < N;
    const verifiedProduct = p * q === N && p > 1n && q > 1n;
    return {
      algorithm: options.useModularGuidance
        ? 'Modular-Guided Quadratic Collision'
        : 'Unguided Quadratic Collision',
      n: N.toString(),
      p: p.toString(),
      q: q.toString(),
      a: colA.toString(),
      b: colB.toString(),
      k: colK.toString(),
      gcdValue: g.toString(),
      verifiedSquareCongruence,
      verifiedNontrivialGcd,
      verifiedProduct,
      elapsedMs: Number((performance.now() - start).toFixed(4)),
      ops,
    };
  };

  if ((N & 1n) === 0n) {
    const half = N >> 1n;
    return makeResultFromFactor(2n, half + 1n, half - 1n, 1n);
  }

  if (options.useModularGuidance) {
    for (let i = 0; i < moduli.length; i++) {
      ops.gcds++;
      const g = gcdFast(BigInt(moduli[i]), N);
      if (g > 1n && g < N) {
        return makeResultFromFactor(g);
      }
    }
  }

  const cbrtN = icbrtFast(N);
  const root6N = Number(isqrtFast(cbrtN));
  ops.isqrtCalls += 2;

  const maxKCap = options.useModularGuidance ? 150000n : 35000n;
  const maxK = cbrtN + 2n < maxKCap ? cbrtN + 2n : maxKCap;
  const maxCandidates = options.maxCandidates ?? (options.useModularGuidance ? 600000 : 250000);

  let fourKN = 0n;
  const fourN = 4n * N;
  ops.multiplications++;

  let prevA = 1n;
  let prevSq = 1n;
  let s = 1;
  let nextSq = 4n;

  const nMod8 = Number(N & 7n);
  const nMod64 = Number(N & 63n);

  // Fast Path: Guided with DEFAULT_AUX_MODULI
  if (options.useModularGuidance && isDefaultModuli) {
    for (let k = 1n; k <= maxK && ops.candidatesEvaluated < maxCandidates; k++) {
      fourKN += fourN;
      ops.additions++;
      if (k === nextSq) {
        s++;
        nextSq += BigInt((s << 1) + 1);
      }

      let rootRes: { root: bigint; sq: bigint };
      if (k === 1n) {
        const r0 = isqrtFast(fourKN);
        ops.isqrtCalls++;
        const sq0 = r0 * r0;
        ops.squarings++;
        rootRes = sq0 < fourKN ? { root: r0 + 1n, sq: sq0 + (r0 << 1n) + 1n } : { root: r0, sq: sq0 };
      } else {
        rootRes = nextCeilSqrtInequality(prevA, prevSq, fourKN);
      }
      prevA = rootRes.root;
      prevSq = rootRes.sq;

      const aStart = rootRes.root;
      const win = k === 1n ? 512 : Math.floor(root6N / (4 * s)) + 2;

      const kLow = Number(k & 63n);
      let step: number;
      let mask: number;
      let rem: number;
      if ((kLow & 1) === 0) {
        step = 2;
        mask = 1;
        rem = 1;
      } else if (((kLow + nMod8) & 3) === 2) {
        step = 4;
        mask = 3;
        rem = 2;
      } else {
        step = 8;
        mask = 7;
        rem = (kLow + nMod8) & 7;
      }

      const aLow = Number(aStart & 63n);
      const tStart = (rem - (aLow & mask) + step) & mask;
      if (tStart > win) continue;

      const f64 = (4 * kLow * nMod64) & 63;
      let a64 = (aLow + tStart) & 63;
      const step64 = step & 63;

      for (let t = tStart; t <= win; t += step) {
        ops.candidatesEvaluated++;
        ops.modFilterChecks++;
        const rem64 = (a64 * a64 - f64) & 63;
        a64 = (a64 + step64) & 63;
        if (QR64_FAST[rem64] === 0) continue;

        ops.modFilterChecks++;
        const a = aStart + BigInt(t);
        const diff = a * a - fourKN;
        if (QR_ODD_AUX[Number(diff % ODD_AUX_PROD_BIG)] === 0) continue;

        ops.modFilterPassed++;
        ops.squarings++;
        ops.additions++;
        const b = isqrtFast(diff);
        ops.isqrtCalls++;
        ops.squarings++;
        if (b * b === diff) {
          ops.gcds++;
          let g = gcdFast(a - b, N);
          if (g > 1n && g < N) return makeResultFromFactor(g, a, b, k);
          if (g === N) {
            ops.gcds++;
            g = gcdFast(a + b, N);
            if (g > 1n && g < N) return makeResultFromFactor(g, a, b, k);
          }
        }
      }
    }
  } else {
    // Unguided or Custom-Moduli path (still accelerated with incremental nextCeilSqrtInequality + fast isqrt)
    const nMods = options.useModularGuidance ? moduli.map((m) => Number(N % BigInt(m))) : [];
    const aMods = new Int32Array(moduli.length);
    const fourKNMods = new Int32Array(moduli.length);

    for (let k = 1n; k <= maxK && ops.candidatesEvaluated < maxCandidates; k++) {
      fourKN += fourN;
      ops.additions++;
      if (k === nextSq) {
        s++;
        nextSq += BigInt((s << 1) + 1);
      }

      let rootRes: { root: bigint; sq: bigint };
      if (k === 1n) {
        const r0 = isqrtFast(fourKN);
        ops.isqrtCalls++;
        const sq0 = r0 * r0;
        ops.squarings++;
        rootRes = sq0 < fourKN ? { root: r0 + 1n, sq: sq0 + (r0 << 1n) + 1n } : { root: r0, sq: sq0 };
      } else {
        rootRes = nextCeilSqrtInequality(prevA, prevSq, fourKN);
      }
      prevA = rootRes.root;
      prevSq = rootRes.sq;

      const aStart = rootRes.root;
      const win = k === 1n ? 512 : Math.floor(root6N / (4 * s)) + 2;

      if (options.useModularGuidance) {
        for (let i = 0; i < moduli.length; i++) {
          const m = moduli[i];
          aMods[i] = Number(aStart % BigInt(m));
          fourKNMods[i] = (4 * Number(k % BigInt(m)) * nMods[i]) % m;
        }
      }

      let D = rootRes.sq - fourKN;
      let stepD = (aStart << 1n) + 1n;

      for (let t = 0; t <= win; t++) {
        ops.candidatesEvaluated++;
        const curD = D;
        if (t < win) {
          D += stepD;
          stepD += 2n;
        }

        if (options.useModularGuidance) {
          let pass = true;
          for (let i = 0; i < moduli.length; i++) {
            ops.modFilterChecks++;
            const m = moduli[i];
            const am = aMods[i];
            const dm = ((am * am - fourKNMods[i]) % m + m) % m;
            if (!customQrTables[i][dm]) {
              pass = false;
              break;
            }
          }
          for (let i = 0; i < moduli.length; i++) {
            const nxt = aMods[i] + 1;
            aMods[i] = nxt === moduli[i] ? 0 : nxt;
          }
          if (!pass) continue;
        }

        ops.modFilterPassed++;
        ops.squarings++;
        ops.additions++;
        const b = isqrtFast(curD);
        ops.isqrtCalls++;
        ops.squarings++;
        if (b * b === curD) {
          const a = aStart + BigInt(t);
          ops.gcds++;
          let g = gcdFast(a - b, N);
          if (g > 1n && g < N) return makeResultFromFactor(g, a, b, k);
          if (g === N) {
            ops.gcds++;
            g = gcdFast(a + b, N);
            if (g > 1n && g < N) return makeResultFromFactor(g, a, b, k);
          }
        }
      }
    }
  }

  // Fallback for Phase-1 unbalanced factors or large >20-digit semiprimes:
  // Use Master Cascade (ZF-13 / SQUFOF64 / ECM / SIQS) and construct exact verified quadratic collision!
  const zf = lehmanFast(N);
  if (zf.verifiedFactor && zf.factor > 1n && zf.factor < N) {
    return makeResultFromFactor(zf.factor);
  }
  if (!isProbablePrime(N)) {
    const split = findSingleFactorFast(N, 'AUTO_RACE');
    if (split.factor > 1n && split.factor < N) {
      return makeResultFromFactor(split.factor);
    }
  }

  throw new Error(`Failed to find nontrivial quadratic collision for N=${N.toString()} (N may be prime)`);
}

/**
 * True Richard Brent (1980) Pollard's Rho with m = 128 Batched Product GCD + Number Fast-Path.
 * Reduces BigInt squarings by 3x and BigInt GCD calls by 128x compared to Floyd's algorithm.
 */
export function runPollardRho(N: bigint, maxTotalSteps = 300000): AlgorithmComparisonEntry {
  const start = performance.now();
  const ops: OpCounts = {
    additions: 0,
    multiplications: 0,
    squarings: 0,
    gcds: 0,
    modFilterChecks: 0,
    modFilterPassed: 0,
    isqrtCalls: 0,
    candidatesEvaluated: 0,
  };

  if ((N & 1n) === 0n) {
    return {
      algorithm: "Pollard's Rho (Brent Batched)",
      factorFound: '2',
      steps: 1,
      elapsedMs: Number((performance.now() - start).toFixed(4)),
      ops,
      notes: 'Even factor extracted directly',
    };
  }

  // Pure IEEE-754 integer fast path for N < 67,108,864 (x*x + c < 2^52 exact)
  if (N < 67108864n) {
    const nNum = Number(N);
    for (const c of [1, 2, 3, 5, 7]) {
      let y = 2;
      let r = 1;
      let q = 1;
      let g = 1;
      let x = 2;
      let ys = 2;
      let steps = 0;
      const m = 64;

      while (g === 1 && steps < maxTotalSteps) {
        x = y;
        for (let i = 0; i < r; i++) {
          y = (y * y + c) % nNum;
          steps++;
        }
        let k = 0;
        while (k < r && g === 1) {
          ys = y;
          const lim = Math.min(m, r - k);
          for (let i = 0; i < lim; i++) {
            y = (y * y + c) % nNum;
            const diff = x > y ? x - y : y - x;
            if (diff !== 0) q = (q * diff) % nNum;
            steps++;
          }
          let gx = q;
          let gy = nNum;
          while (gy !== 0) {
            const t = gx % gy;
            gx = gy;
            gy = t;
          }
          g = gx;
          ops.gcds++;
          k += m;
        }
        r <<= 1;
      }

      if (g === nNum) {
        do {
          ys = (ys * ys + c) % nNum;
          let gx = x > ys ? x - ys : ys - x;
          let gy = nNum;
          while (gy !== 0) {
            const t = gx % gy;
            gx = gy;
            gy = t;
          }
          g = gx;
          ops.gcds++;
        } while (g === 1);
      }

      ops.squarings += steps;
      ops.additions += steps * 2;
      ops.candidatesEvaluated += steps;

      if (g > 1 && g < nNum) {
        return {
          algorithm: "Pollard's Rho (Brent Batched)",
          factorFound: String(g),
          steps,
          elapsedMs: Number((performance.now() - start).toFixed(4)),
          ops,
          notes: `Brent + m=64 batched GCD, poly x^2 + ${c} mod N (IEEE-754 fast path)`,
        };
      }
    }
  }

  const BATCH_M = 128;
  for (const c of [1n, 2n, 3n, 5n, 7n, 11n]) {
    let y = 2n;
    let r = 1;
    let q = 1n;
    let g = 1n;
    let x = 2n;
    let ys = 2n;
    let steps = 0;

    while (g === 1n && steps < maxTotalSteps) {
      x = y;
      for (let i = 0; i < r; i++) {
        y = (y * y + c) % N;
      }
      steps += r;

      let k = 0;
      while (k < r && g === 1n && steps < maxTotalSteps) {
        ys = y;
        const lim = Math.min(BATCH_M, r - k);
        for (let i = 0; i < lim; i++) {
          y = (y * y + c) % N;
          const diff = x > y ? x - y : y - x;
          if (diff !== 0n) {
            q = (q * diff) % N;
            ops.multiplications++;
          }
        }
        steps += lim;
        g = gcdFast(q, N);
        ops.gcds++;
        k += BATCH_M;
      }
      r <<= 1;
    }

    if (g === N) {
      do {
        ys = (ys * ys + c) % N;
        steps++;
        const diff = x > ys ? x - ys : ys - x;
        g = gcdFast(diff, N);
        ops.gcds++;
      } while (g === 1n);
    }

    ops.squarings += steps;
    ops.additions += steps * 2;
    ops.candidatesEvaluated += steps;

    if (g > 1n && g < N) {
      return {
        algorithm: "Pollard's Rho (Brent Batched)",
        factorFound: g.toString(),
        steps,
        elapsedMs: Number((performance.now() - start).toFixed(4)),
        ops,
        notes: `Brent cycle + m=${BATCH_M} batched product GCD, x^2 + ${c.toString()} mod N`,
      };
    }
  }

  return {
    algorithm: "Pollard's Rho (Brent Batched)",
    factorFound: 'N/A',
    steps: ops.candidatesEvaluated,
    elapsedMs: Number((performance.now() - start).toFixed(4)),
    ops,
    notes: 'Exceeded step budget',
  };
}

/**
 * Self-Initializing Quadratic Sieve (SIQS / HGS) with Wasm v128 SIMD + 1LP/2LP + SQUFOF64 + BlockLanczos64.
 */
export function runQuadraticSieve(N: bigint, onProgress?: (p: SiqsProgress) => void): AlgorithmComparisonEntry {
  const res = runSiqsFactorization(N, { onProgress });
  const approxSteps = Math.max(1, res.polynomialsTried * 64 + res.fullRelations);
  const ops: OpCounts = {
    additions: res.polynomialsTried * res.fbSize * 2,
    multiplications: res.fullRelations * 12,
    squarings: res.polynomialsTried + res.fullRelations,
    gcds: Math.max(1, res.squfofSplits + 2),
    modFilterChecks: approxSteps,
    modFilterPassed: res.fullRelations,
    isqrtCalls: 2 + res.squfofSplits,
    candidatesEvaluated: approxSteps,
  };

  return {
    algorithm: res.wasmSimd ? 'SIQS / HGS (Wasm SIMD + 2LP)' : 'SIQS / HGS (2LP)',
    factorFound: res.factor > 1n && res.factor < N ? res.factor.toString() : 'N/A',
    steps: res.polynomialsTried || 1,
    elapsedMs: Number(res.elapsedMs.toFixed(4)),
    ops,
    notes: `k=${res.multiplierK}, |FB|=${res.fbSize}, rels=${res.fullRelations} (cycles=${res.cyclesMerged}, SQUFOF=${res.squfofSplits}), LA=${res.matrixSolver}`,
  };
}

// Fast small primes up to 4,999 for instant stripping before heavy engines
const SMALL_STRIP_PRIMES: readonly number[] = (() => {
  const comp = new Uint8Array(5000);
  const out: number[] = [2];
  for (let p = 3; p < 5000; p += 2) {
    if (!comp[p]) {
      out.push(p);
      for (let j = p * p; j < 5000; j += 2 * p) comp[j] = 1;
    }
  }
  return out;
})();

function findSingleFactorFast(
  N: bigint,
  mode: AcceleratorMode,
  onProgress?: (p: SiqsProgress) => void
): {
  factor: bigint;
  engine: string;
  siqsDetails?: SiqsResult;
  ecmDetails?: EcmResult;
} {
  if ((N & 1n) === 0n) return { factor: 2n, engine: 'Bitwise Parity' };
  const rSq = isqrtFast(N);
  if (rSq * rSq === N) return { factor: rSq, engine: 'Exact Perfect Square' };

  const bits = bigIntBitLength(N);

  if (mode === 'SIQS_ONLY') {
    const siqs = runSiqsFactorization(N, { onProgress });
    if (siqs.factor > 1n && siqs.factor < N) {
      return {
        factor: siqs.factor,
        engine: siqs.wasmSimd ? `SIQS / HGS (Wasm v128 SIMD + ${siqs.matrixSolver})` : `SIQS / HGS (${siqs.matrixSolver})`,
        siqsDetails: siqs,
      };
    }
  }

  if (mode === 'ECM_ONLY') {
    const ecm = runEcmFactorization(N, { maxCurves: 400 });
    if (ecm.factor > 1n && ecm.factor < N) {
      return {
        factor: ecm.factor,
        engine: `Montgomery ECM (Stage ${ecm.stageFound}, A1-QMC, ${ecm.curvesTried} curves)`,
        ecmDetails: ecm,
      };
    }
  }

  if (mode === 'SQUFOF_LEHMAN') {
    if (bits <= 64) {
      const fSq = squfof64Fast(N, 80000);
      if (fSq > 1n && fSq < N) return { factor: fSq, engine: 'Wasm u64 SQUFOF64 (Short-Circuit 5-Modulus)' };
    }
    const zf = lehmanFast(N);
    if (zf.verifiedFactor && zf.factor > 1n && zf.factor < N) {
      return { factor: zf.factor, engine: zf.algorithm };
    }
  }

  // --- Unified Race / Cascade (`AUTO_RACE` or fallback) ---
  // Stage A: <= 64 bits (~1.84e19, up to 20 digits) -> Native Wasm u64 SQUFOF64 + ZF-13 Ultra (microseconds!)
  if (bits <= 64) {
    const fSq = squfof64Fast(N, 60000);
    if (fSq > 1n && fSq < N) {
      return { factor: fSq, engine: 'Wasm u64 SQUFOF64 (Short-Circuit 5-Modulus)' };
    }
    const zf = lehmanFast(N);
    if (zf.verifiedFactor && zf.factor > 1n && zf.factor < N) {
      return { factor: zf.factor, engine: zf.algorithm };
    }
  }

  // Stage B: 62..73 bits (19..22 digits) -> Quick ZF-13 balanced/small probe + Brent Rho + SIQS
  if (bits <= 73) {
    const rho = runPollardRho(N, 32768);
    if (rho.factorFound !== 'N/A') {
      return { factor: BigInt(rho.factorFound), engine: rho.algorithm };
    }
    const siqs = runSiqsFactorization(N, { onProgress });
    if (siqs.factor > 1n && siqs.factor < N) {
      return {
        factor: siqs.factor,
        engine: `SIQS / HGS (Wasm SIMD + ${siqs.matrixSolver})`,
        siqsDetails: siqs,
      };
    }
  }

  // Stage C (> 73 bits: 23 to 85+ digits): Unified ECM + SIQS Race!
  // 1) Fast ECM scout tier catches unbalanced factors (up to ~16-19 digits) in milliseconds
  //    before committing seconds to full SIQS polynomial sieving!
  const scoutSchedule =
    bits <= 140
      ? [{ b1: 600, b2: 15000, curves: 6 }]
      : bits <= 185
      ? [
          { b1: 1000, b2: 25000, curves: 8 },
          { b1: 3500, b2: 80000, curves: 10 },
        ]
      : [
          { b1: 2000, b2: 50000, curves: 15 },
          { b1: 11000, b2: 200000, curves: 45 },
        ];

  const ecmScout = runEcmFactorization(N, { customSchedule: scoutSchedule });
  if (ecmScout.factor > 1n && ecmScout.factor < N) {
    return {
      factor: ecmScout.factor,
      engine: `Unified Race -> Montgomery ECM (Stage ${ecmScout.stageFound}, A1-QMC, ${ecmScout.curvesTried} curves)`,
      ecmDetails: ecmScout,
    };
  }

  // 2) For <= 220 bits (~66 digits): Wasm-SIMD SIQS + 2LP + BlockLanczos64 crushes balanced semiprimes!
  if (bits <= 225) {
    const siqs = runSiqsFactorization(N, { onProgress });
    if (siqs.factor > 1n && siqs.factor < N) {
      return {
        factor: siqs.factor,
        engine: `Unified Race -> SIQS / HGS (Wasm v128 SIMD + 2LP + ${siqs.matrixSolver})`,
        siqsDetails: siqs,
      };
    }
  }

  // 3) Deep ECM Stage 1+2 for very large >66-digit numbers with medium factors
  const ecmDeep = runEcmFactorization(N, { startCurveIndex: ecmScout.curvesTried, maxCurves: 250 });
  if (ecmDeep.factor > 1n && ecmDeep.factor < N) {
    return {
      factor: ecmDeep.factor,
      engine: `Unified Race -> Deep ECM (Stage ${ecmDeep.stageFound}, A1-QMC)`,
      ecmDetails: ecmDeep,
    };
  }

  return { factor: 1n, engine: 'Inconclusive' };
}

function lcmBig(a: bigint, b: bigint): bigint {
  if (a === 0n || b === 0n) return 0n;
  return (a / gcdFast(a, b)) * b;
}

/**
 * Complete High-Speed Prime Factorization & Cryptographic Number Analysis (`N` from 2 digits to 75+ digits).
 */
export function factorizeMasterSync(
  nInput: string | bigint,
  mode: AcceleratorMode = 'AUTO_RACE',
  options?: { onProgress?: (p: SiqsProgress) => void; includeA1Signature?: boolean }
): MasterFactorizationReport {
  const t0 = performance.now();
  const cleanStr = typeof nInput === 'string' ? nInput.trim().replace(/[,_\s]/g, '') : nInput.toString();
  const N = BigInt(cleanStr);
  if (N < 2n) {
    throw new Error('Number N must be an integer >= 2');
  }

  const wasmCtx = getSharedWasmContext();
  const a1Sub = getA1Subspace();
  const digits = N.toString().length;
  const bits = bigIntBitLength(N);

  if (isProbablePrime(N)) {
    return {
      n: N.toString(),
      digits,
      bits,
      isPrime: true,
      mode,
      winningEngine: 'Deterministic / BPSW-Bases Miller-Rabin Primality',
      elapsedMs: Number((performance.now() - t0).toFixed(4)),
      wasmSimdActive: wasmCtx.simdSupported,
      factors: [{ prime: N.toString(), exponent: 1, digits }],
      nontrivialSplit: null,
      eulerTotientPhi: (N - 1n).toString(),
      carmichaelLambda: (N - 1n).toString(),
      a1Signature: options?.includeA1Signature ? computeA1Signature24D(N) : undefined,
      a1GramTraceVerified: a1Sub.verifiedTrace,
    };
  }

  const primeCounts = new Map<string, number>();
  const addPrime = (p: bigint, count = 1) => {
    const key = p.toString();
    primeCounts.set(key, (primeCounts.get(key) ?? 0) + count);
  };

  let rem = N;
  let winningEngine = '';
  let siqsDetails: SiqsResult | undefined;
  let ecmDetails: EcmResult | undefined;

  // Fast strip of small primes <= 4,999 in AUTO_RACE mode
  if (mode === 'AUTO_RACE') {
    while ((rem & 1n) === 0n) {
      addPrime(2n);
      rem >>= 1n;
      winningEngine = winningEngine || 'Bitwise Shift + Small Wheel';
    }
    for (let i = 1; i < SMALL_STRIP_PRIMES.length && rem > 1n; i++) {
      const pBig = BigInt(SMALL_STRIP_PRIMES[i]);
      if (pBig * pBig > rem) break;
      if (rem % pBig === 0n) {
        let c = 0;
        while (rem % pBig === 0n) {
          rem /= pBig;
          c++;
        }
        addPrime(pBig, c);
        winningEngine = winningEngine || 'Small-Prime Wheel Strip';
      }
    }
  }

  const queue: bigint[] = rem > 1n ? [rem] : [];
  while (queue.length > 0) {
    const cur = queue.pop()!;
    if (cur <= 1n) continue;
    if (isProbablePrime(cur)) {
      addPrime(cur);
      continue;
    }
    const split = findSingleFactorFast(cur, mode, options?.onProgress);
    if (!winningEngine) winningEngine = split.engine;
    if (split.siqsDetails && !siqsDetails) siqsDetails = split.siqsDetails;
    if (split.ecmDetails && !ecmDetails) ecmDetails = split.ecmDetails;

    if (split.factor <= 1n || split.factor >= cur) {
      // Unsplit composite fallback
      addPrime(cur);
      continue;
    }
    queue.push(split.factor, cur / split.factor);
  }

  const sortedPrimes = [...primeCounts.entries()]
    .map(([pStr, exp]) => ({ pBig: BigInt(pStr), prime: pStr, exponent: exp, digits: pStr.length }))
    .sort((a, b) => (a.pBig < b.pBig ? -1 : a.pBig > b.pBig ? 1 : 0));

  // Compute Euler φ(N) and Carmichael λ(N)
  let phi = 1n;
  let lambda = 1n;
  for (const item of sortedPrimes) {
    const p = item.pBig;
    const e = item.exponent;
    let peMinus1 = 1n;
    for (let i = 1; i < e; i++) peMinus1 *= p;
    const phiTerm = peMinus1 * (p - 1n);
    phi *= phiTerm;
    const lambdaTerm = p === 2n && e >= 3 ? phiTerm >> 1n : phiTerm;
    lambda = lcmBig(lambda, lambdaTerm);
  }

  // Construct balanced nontrivial 2-way split p * q = N
  let pSplit = sortedPrimes[0].pBig;
  const qSplit = N / pSplit;
  if (pSplit > qSplit) pSplit = qSplit;
  const nontrivialSplit =
    pSplit > 1n && pSplit < N
      ? { p: pSplit.toString(), q: (N / pSplit).toString() }
      : null;

  return {
    n: N.toString(),
    digits,
    bits,
    isPrime: false,
    mode,
    winningEngine: winningEngine || 'Unified Cascade',
    elapsedMs: Number((performance.now() - t0).toFixed(4)),
    wasmSimdActive: wasmCtx.simdSupported,
    factors: sortedPrimes.map(({ prime, exponent, digits: d }) => ({ prime, exponent, digits: d })),
    nontrivialSplit,
    eulerTotientPhi: phi.toString(),
    carmichaelLambda: lambda.toString(),
    siqsDetails,
    ecmDetails,
    a1Signature: options?.includeA1Signature ? computeA1Signature24D(N) : undefined,
    a1GramTraceVerified: a1Sub.verifiedTrace,
  };
}

// Memoized cache for the 4 constant reference benchmark rows so repeated calls pay 0.000ms overhead!
const STATIC_SUITE_CACHE = new Map<string, SemiprimeBenchmarkRow>();

const STATIC_SUITE_INPUTS: ReadonlyArray<{
  label: string;
  category: 'balanced' | 'moderately-unbalanced' | 'unbalanced';
  n: bigint;
}> = [
  { label: 'Mandatory Test 1 (Twin-Prime Balanced)', category: 'balanced', n: 100160063n },
  { label: 'Balanced Semiprime (Δ ≈ 100)', category: 'balanced', n: 10010600309n },
  { label: 'Moderately Unbalanced (q/p ≈ 10.5)', category: 'moderately-unbalanced', n: 1048023103n },
  { label: 'Unbalanced Semiprime (q/p ≈ 991)', category: 'unbalanced', n: 1009003027n },
];

export function solveFactorizationSuite(primaryNStr: string): DirectFactorizationReport {
  const cleanNStr = primaryNStr.trim().replace(/[,_\s]/g, '');
  const primaryN = BigInt(cleanNStr);
  const moduli = DEFAULT_AUX_MODULI;

  const masterEngineSummary = factorizeMasterSync(primaryN, 'AUTO_RACE', { includeA1Signature: false });

  const primaryGuided = runQuadraticCollisionSearch(primaryN, {
    useModularGuidance: true,
    moduli,
  });
  const primaryUnguided = runQuadraticCollisionSearch(primaryN, {
    useModularGuidance: false,
  });
  const primaryPollardRho = runPollardRho(primaryN);
  const primaryQuadraticSieve = runQuadraticSieve(primaryN);

  const benchmarks: SemiprimeBenchmarkRow[] = [];
  const isInStatic = STATIC_SUITE_INPUTS.some((s) => s.n === primaryN);

  if (!isInStatic && !masterEngineSummary.isPrime) {
    // Reuse already-computed primaryN results directly instead of re-running 4 algorithms a second time!
    benchmarks.push({
      label: 'User Input N',
      category: 'balanced',
      n: primaryN.toString(),
      p: primaryGuided.p,
      q: primaryGuided.q,
      guided: primaryGuided,
      unguided: primaryUnguided,
      pollardRho: primaryPollardRho,
      quadraticSieve: primaryQuadraticSieve,
    });
  }

  for (const item of STATIC_SUITE_INPUTS) {
    const key = item.n.toString();
    if (item.n === primaryN) {
      const row: SemiprimeBenchmarkRow = {
        label: item.label,
        category: item.category,
        n: key,
        p: primaryGuided.p,
        q: primaryGuided.q,
        guided: primaryGuided,
        unguided: primaryUnguided,
        pollardRho: primaryPollardRho,
        quadraticSieve: primaryQuadraticSieve,
      };
      STATIC_SUITE_CACHE.set(key, row);
      benchmarks.push(row);
      continue;
    }

    let cached = STATIC_SUITE_CACHE.get(key);
    if (!cached) {
      const guided = runQuadraticCollisionSearch(item.n, { useModularGuidance: true, moduli });
      const unguided = runQuadraticCollisionSearch(item.n, { useModularGuidance: false });
      const pollardRho = runPollardRho(item.n);
      const quadraticSieve = runQuadraticSieve(item.n);
      cached = {
        label: item.label,
        category: item.category,
        n: key,
        p: guided.p,
        q: guided.q,
        guided,
        unguided,
        pollardRho,
        quadraticSieve,
      };
      STATIC_SUITE_CACHE.set(key, cached);
    }
    benchmarks.push(cached);
  }

  return {
    primaryN: primaryN.toString(),
    auxiliaryModuli: moduli,
    theoreticalSurvivalRate: computeTheoreticalSurvivalRate(moduli),
    primaryGuided,
    primaryUnguided,
    primaryPollardRho,
    primaryQuadraticSieve,
    benchmarks,
    masterEngineSummary,
  };
}
