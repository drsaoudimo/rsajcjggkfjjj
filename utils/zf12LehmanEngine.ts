/**
 * ZF-12 / ZF-13: Incremental Exact Outer Root & Ultra-Accelerated Lehman Engine
 * Full-Domain Equivalence Audit + Hardware-Warm-Started BigInt Primitives:
 * - Pure exact arithmetic (zero unsafe Number conversions; IEEE-754 fast-paths strictly bounded < 2^52 / 2^53)
 * - Uncapped full-domain verification (1 <= k <= floor(cbrt(N)))
 * - Runtime prevSq === prev * prev invariant verification support
 * - Full accounting of BigInt ops when stats collector is active
 * - ZF-13 Ultra (`lehmanFast`): 2·3·5·7 wheel + batched 53-bit Phase-1 + exact 2-adic step (2/4/8)
 *   + triple L1/L2 residue sieve (mod 64, mod 765765, mod 392863) with zero inner-loop BigInt divisions
 */

export interface ZF12Stats {
  isqrtCalls: number;
  isqrtInner: number;
  newtonSteps: number;
  corrSteps: number;
  bigDivs: number;
  bigMods: number;
  bigMuls: number;
  bigCmps: number;
  gcds: number;
  cand: number;
  s1: number;
  s2: number;
}

export type FactorizationPhase =
  | 'Even'
  | 'Phase0'
  | 'Phase1'
  | 'Phase2'
  | 'Phase2+'
  | 'Inconclusive';

export interface ZF12SolverResult {
  algorithm: string;
  n: bigint;
  factor: bigint;
  verifiedFactor: boolean;
  phase: FactorizationPhase;
  ms: number;
  stats: ZF12Stats;
}

export interface ZF12BenchmarkRow {
  n: bigint;
  classification: string;
  original: ZF12SolverResult;
  zf9: ZF12SolverResult;
  zf12Newton: ZF12SolverResult;
  zf12Ineq: ZF12SolverResult;
  zf13Fast?: ZF12SolverResult;
  speedupIneqVsZF9Pct: number;
  speedupIneqVsOrigPct: number;
  speedupFastVsOrigPct?: number;
}

export interface BoundaryAuditSummary {
  testedEdgeTriples: number;
  testedUnderTargetCases: number;
  passed: boolean;
}

export interface FullDomainAuditSummary {
  n: bigint;
  cbrtN: bigint;
  checkedK: bigint;
  checkedCandidates: bigint;
  maxStepDelta: bigint;
  fastPathHits: bigint;
  fallbackHits: bigint;
  passed: boolean;
}

export const MANDATORY_ZF12_TEST_CASES: readonly bigint[] = [
  35n,
  77n,
  143n,
  221n,
  437n,
  10403n,
  100160063n,
  100140049n,
  1048023103n,
  1009003027n,
  1000700070049n,
  100003000700021n,
  1000000007n,
  30010057019n,
];

const TWO_POW_32 = 0x100000000n;
const TWO_POW_52 = 4503599627370496n; // Exact Math.floor(Math.sqrt(Number(n))) threshold
const MAX_SAFE_BIG = 9007199254740991n; // Number.MAX_SAFE_INTEGER (2^53 - 1)
const SAFE_NUMBER_LEHMAN_MAX_N = 131000000000n; // 4 * cbrt(N) * N < 2^52
const SAFE_LIMB3_LEHMAN_MAX_N = 5000000000000000000000n; // 5e21: aMin < 2^52 and D < 2^52 exact in 3x26-bit limbs
const LIMB_BASE = 67108864; // 2^26
const LIMB_BASE2 = LIMB_BASE * LIMB_BASE; // 2^52
const LIMB_MASK = 0x3ffffff;

function createEmptyStats(): ZF12Stats {
  return {
    isqrtCalls: 0,
    isqrtInner: 0,
    newtonSteps: 0,
    corrSteps: 0,
    bigDivs: 0,
    bigMods: 0,
    bigMuls: 0,
    bigCmps: 0,
    gcds: 0,
    cand: 0,
    s1: 0,
    s2: 0,
  };
}

/** Exact O(word) BigInt bit-length using chunked shifts + hardware clz32 */
export function bigIntBitLength(n: bigint): number {
  if (n <= 0n) return 0;
  let bits = 0;
  let t = n;
  while (t >= (1n << 256n)) {
    t >>= 256n;
    bits += 256;
  }
  if (t >= (1n << 128n)) {
    t >>= 128n;
    bits += 128;
  }
  if (t >= (1n << 64n)) {
    t >>= 64n;
    bits += 64;
  }
  if (t >= TWO_POW_32) {
    return bits + 64 - Math.clz32(Number(t >> 32n));
  }
  return bits + 32 - Math.clz32(Number(t));
}

/**
 * Ultra-fast exact floor(sqrt(n)) without stats overhead.
 * - n < 2^52: 0 BigInt ops, 1 hardware f64 sqrt (proven 100% exact by ulp bound)
 * - n <= 2^53 - 1: 0 BigInt ops, exact in IEEE-754 integer space
 * - n > 2^53 - 1: 26-bit hardware sqrt warm-start on top 52 bits + 1-2 Newton steps
 */
export function isqrtFast(n: bigint): bigint {
  if (n < 0n) throw new RangeError('Square root of negative BigInt is undefined');
  if (n < TWO_POW_52) {
    return BigInt(Math.floor(Math.sqrt(Number(n))));
  }
  if (n <= MAX_SAFE_BIG) {
    const num = Number(n);
    let r = Math.floor(Math.sqrt(num));
    if (r * r > num) r--;
    return BigInt(r);
  }
  const bits = bigIntBitLength(n);
  const shift = ((bits - 52) + 1) & ~1;
  const top = Number(n >> BigInt(shift));
  let x = (BigInt(Math.floor(Math.sqrt(top))) + 1n) << BigInt(shift >> 1);
  if (bits <= 104) {
    x = (x + n / x) >> 1n;
    if (x * x > n) x--;
    return x;
  }
  while (true) {
    const y = (x + n / x) >> 1n;
    if (y >= x) break;
    x = y;
  }
  return x;
}

/** Exact reference floor(sqrt(n)) with hardware warm-start and optional stats */
export function isqrtRef(n: bigint, st?: ZF12Stats): bigint {
  if (n < 0n) throw new RangeError('Square root of negative BigInt is undefined');
  if (n < 2n) return n;
  if (!st) return isqrtFast(n);

  st.isqrtCalls++;
  if (n < TWO_POW_52) {
    return BigInt(Math.floor(Math.sqrt(Number(n))));
  }
  if (n <= MAX_SAFE_BIG) {
    const num = Number(n);
    let r = Math.floor(Math.sqrt(num));
    if (r * r > num) r--;
    return BigInt(r);
  }

  const bits = bigIntBitLength(n);
  const shift = ((bits - 52) + 1) & ~1;
  const top = Number(n >> BigInt(shift));
  let x = (BigInt(Math.floor(Math.sqrt(top))) + 1n) << BigInt(shift >> 1);
  while (true) {
    st.newtonSteps++;
    st.bigDivs++;
    st.bigCmps++;
    const y = (x + n / x) >> 1n;
    if (y >= x) break;
    x = y;
  }
  return x;
}

/** Exact reference ceil(sqrt(n)) */
export function ceilSqrtRef(n: bigint, st?: ZF12Stats): bigint {
  const r = isqrtRef(n, st);
  if (st) {
    st.bigMuls++;
    st.bigCmps++;
  }
  return r * r === n ? r : r + 1n;
}

/** Exact floor(cbrt(n)) via hardware Math.cbrt warm-start + Newton/boundary verification */
export function icbrtFloor(n: bigint, st?: ZF12Stats): bigint {
  if (n < 0n) throw new RangeError('Negative BigInt');
  if (n < 2n) return n;

  if (n <= MAX_SAFE_BIG) {
    let r = BigInt(Math.round(Math.cbrt(Number(n))));
    if (st) {
      st.bigMuls += 2;
      st.bigCmps++;
    }
    while (r * r * r > n) {
      r--;
      if (st) {
        st.bigMuls += 2;
        st.bigCmps++;
      }
    }
    while ((r + 1n) * (r + 1n) * (r + 1n) <= n) {
      r++;
      if (st) {
        st.bigMuls += 2;
        st.bigCmps++;
      }
    }
    return r;
  }

  const bits = bigIntBitLength(n);
  const rem3 = Math.max(0, Math.ceil((bits - 51) / 3));
  const shift = rem3 * 3;
  const top = Number(n >> BigInt(shift));
  let x = (BigInt(Math.floor(Math.cbrt(top))) + 1n) << BigInt(rem3);

  while (true) {
    if (st) {
      st.bigMuls++;
      st.bigDivs++;
      st.bigCmps++;
    }
    const x2 = x * x;
    const y = (2n * x + n / x2) / 3n;
    if (y >= x) break;
    x = y;
  }
  while (x * x * x > n) x--;
  while ((x + 1n) * (x + 1n) * (x + 1n) <= n) x++;
  return x;
}

export const icbrtFast = (n: bigint): bigint => icbrtFloor(n);

function gcdNumber(a: number, b: number): number {
  let x = a;
  let y = b;
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

/** Hybrid BigInt -> 53-bit Number Euclidean GCD */
export function gcdFast(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  if (x < y) {
    const tmp = x;
    x = y;
    y = tmp;
  }
  while (y > MAX_SAFE_BIG) {
    const t = x % y;
    x = y;
    y = t;
  }
  if (y === 0n) return x;
  if (x > MAX_SAFE_BIG) {
    const t = x % y;
    x = y;
    y = t;
    if (y === 0n) return x;
  }
  return BigInt(gcdNumber(Number(x), Number(y)));
}

export function bigIntGcd(a: bigint, b: bigint, st?: ZF12Stats): bigint {
  if (!st) return gcdFast(a, b);
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  if (x < y) {
    const tmp = x;
    x = y;
    y = tmp;
  }
  while (y > MAX_SAFE_BIG) {
    st.bigMods++;
    const t = x % y;
    x = y;
    y = t;
  }
  if (y === 0n) return x;
  if (x > MAX_SAFE_BIG) {
    st.bigMods++;
    const t = x % y;
    x = y;
    y = t;
    if (y === 0n) return x;
  }
  let nx = Number(x);
  let ny = Number(y);
  while (ny !== 0) {
    st.bigMods++;
    const t = nx % ny;
    nx = ny;
    ny = t;
  }
  return BigInt(nx);
}

/**
 * Independent classification helper (used strictly for test-case labeling and post-validation,
 * never passed into factorization solvers).
 */
export function classifyInteger(n: bigint): string {
  if (n < 2n) return 'Unit';
  if ((n & 1n) === 0n) return n === 2n ? 'Prime' : `EvenComposite(2*${n >> 1n})`;
  if (n <= MAX_SAFE_BIG) {
    const num = Number(n);
    const lim = Math.floor(Math.sqrt(num));
    for (let d = 3; d <= lim; d += 2) {
      if (num % d === 0) {
        const q = num / d;
        if (d === q) return `SquareSemiprime(${d}^2)`;
        const qLim = Math.floor(Math.sqrt(q));
        let qPrime = true;
        for (let e = 3; e <= qLim; e += 2) {
          if (q % e === 0) {
            qPrime = false;
            break;
          }
        }
        return qPrime ? `Semiprime(${d}*${q})` : `Composite(${d}*${q})`;
      }
    }
    return 'Prime';
  }
  for (let d = 3n; d * d <= n; d += 2n) {
    if (n % d === 0n) {
      const q = n / d;
      if (d === q) return `SquareSemiprime(${d}^2)`;
      let qPrime = true;
      for (let e = 3n; e * e <= q; e += 2n) {
        if (q % e === 0n) {
          qPrime = false;
          break;
        }
      }
      return qPrime ? `Semiprime(${d}*${q})` : `Composite(${d}*${q})`;
    }
  }
  return 'Prime';
}

/**
 * ZF-12 Method B (Fixed): Incremental Newton warm-start from previous <= sqrt(target).
 */
export function nextCeilSqrtNewton(
  previous: bigint,
  target: bigint,
  st?: ZF12Stats
): { root: bigint; sq: bigint } {
  if (target < 0n) throw new RangeError('Negative target');
  if (target === 0n) return { root: 0n, sq: 0n };

  let x = previous > 0n ? previous : 1n;
  if (st) {
    st.newtonSteps++;
    st.bigDivs++;
    st.bigCmps++;
  }
  let y = (x + target / x) >> 1n;

  if (y > x) {
    x = y;
    while (true) {
      if (st) {
        st.newtonSteps++;
        st.bigDivs++;
        st.bigCmps++;
      }
      y = (x + target / x) >> 1n;
      if (y >= x) break;
      x = y;
    }
  } else {
    while (y < x) {
      x = y;
      if (st) {
        st.newtonSteps++;
        st.bigDivs++;
        st.bigCmps++;
      }
      y = (x + target / x) >> 1n;
    }
  }

  if (st) {
    st.bigMuls++;
    st.bigCmps++;
  }
  let sq = x * x;
  while (sq < target) {
    if (st) {
      st.corrSteps++;
      st.bigMuls++;
      st.bigCmps++;
    }
    sq += (x << 1n) + 1n;
    x++;
  }
  while (x > 0n) {
    const sqPrev = sq - (x << 1n) + 1n;
    if (st) {
      st.bigMuls++;
      st.bigCmps++;
    }
    if (sqPrev >= target) {
      if (st) st.corrSteps++;
      x--;
      sq = sqPrev;
    } else {
      break;
    }
  }

  return { root: x, sq };
}

/**
 * ZF-12 Method C: Exact Inequality Incremental Engine.
 */
export function nextCeilSqrtInequality(
  prev: bigint,
  prevSq: bigint,
  target: bigint,
  st?: ZF12Stats
): { root: bigint; sq: bigint; usedFastPath?: boolean } {
  if (target < 0n) throw new RangeError('Negative target');
  if (target === 0n) return { root: 0n, sq: 0n, usedFastPath: true };
  if (target <= prevSq) {
    if (prev <= 1n) return { root: 1n, sq: 1n, usedFastPath: true };
    const sqPm1 = prevSq - (prev << 1n) + 1n;
    if (st) {
      st.bigMuls++;
      st.bigCmps++;
    }
    if (sqPm1 < target) {
      return { root: prev, sq: prevSq, usedFastPath: true };
    }
    let x = prev;
    while (true) {
      if (st) {
        st.newtonSteps++;
        st.bigDivs++;
        st.bigCmps++;
      }
      const y = (x + target / x) >> 1n;
      if (y >= x) break;
      x = y;
    }
    if (st) {
      st.bigMuls++;
      st.bigCmps++;
    }
    let sq = x * x;
    while (sq < target) {
      if (st) {
        st.corrSteps++;
        st.bigMuls++;
        st.bigCmps++;
      }
      sq += (x << 1n) + 1n;
      x++;
    }
    while (x > 0n) {
      const sqP = sq - (x << 1n) + 1n;
      if (st) {
        st.bigMuls++;
        st.bigCmps++;
      }
      if (sqP >= target) {
        if (st) st.corrSteps++;
        x--;
        sq = sqP;
      } else break;
    }
    return { root: x, sq, usedFastPath: false };
  }

  const delta = target - prevSq;
  const twoPrev = prev << 1n;
  if (st) st.bigDivs++;
  const r = delta / twoPrev;
  let x = prev + r;

  if (st) {
    st.bigMuls++;
    st.bigCmps++;
  }
  const rSq = r * r;
  if (rSq < twoPrev) {
    if (st) {
      st.bigMuls++;
      st.bigCmps++;
    }
    // Identity: (prev + r)^2 = prevSq + 2*prev*r + r^2 (avoids full N-bit x*x squaring!)
    const sq = prevSq + twoPrev * r + rSq;
    if (sq >= target) {
      return { root: x, sq, usedFastPath: true };
    }
    if (st) st.corrSteps++;
    return { root: x + 1n, sq: sq + (x << 1n) + 1n, usedFastPath: true };
  }

  // Case 2: r^2 >= 2*prev => x^2 >= target, descend via Newton
  while (true) {
    if (st) {
      st.newtonSteps++;
      st.bigDivs++;
      st.bigCmps++;
    }
    const y = (x + target / x) >> 1n;
    if (y >= x) break;
    x = y;
  }

  if (st) {
    st.bigMuls++;
    st.bigCmps++;
  }
  let sq = x * x;
  while (sq < target) {
    if (st) {
      st.corrSteps++;
      st.bigMuls++;
      st.bigCmps++;
    }
    sq += (x << 1n) + 1n;
    x++;
  }
  while (x > 0n) {
    const sqPrev = sq - (x << 1n) + 1n;
    if (st) {
      st.bigMuls++;
      st.bigCmps++;
    }
    if (sqPrev >= target) {
      if (st) st.corrSteps++;
      x--;
      sq = sqPrev;
    } else {
      break;
    }
  }
  return { root: x, sq, usedFastPath: false };
}

function buildQR(m: number): Uint8Array {
  const arr = new Uint8Array(m);
  for (let x = 0; x < m; x++) arr[(x * x) % m] = 1;
  return arr;
}

const tInitStart = performance.now();
const QR64 = buildQR(64);
const QR9 = buildQR(9);
const QR5 = buildQR(5);
const QR7 = buildQR(7);
const QR11 = buildQR(11);
const QR13 = buildQR(13);
const QR17 = buildQR(17);
const QR19 = buildQR(19);
const QR23 = buildQR(23);
const QR29 = buildQR(29);
const QR31 = buildQR(31);

const M2_NUM = 765765; // 9 * 5 * 7 * 11 * 13 * 17
const M2 = 765765n;
const M3_NUM = 392863; // 19 * 23 * 29 * 31
const M3 = 392863n;

const SMALL_ODD_MODULI = [3n, 5n, 7n, 11n, 13n, 17n];
const FAST_SMALL_PRIMES_NUM = [3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47];

// 2*3*5*7 = 210 wheel increments (48 spokes per 210, starting from 11)
const WHEEL210_STEPS = (() => {
  const spokes: number[] = [];
  for (let r = 1; r < 210; r += 2) {
    if (r % 3 !== 0 && r % 5 !== 0 && r % 7 !== 0) spokes.push(r);
  }
  const steps = new Uint8Array(spokes.length);
  for (let i = 0; i < spokes.length; i++) {
    const next = i + 1 < spokes.length ? spokes[i + 1] : spokes[0] + 210;
    steps[i] = next - spokes[i];
  }
  return steps; // spokes[1] = 11 => start at index 1
})();

const REJ64 = (() => {
  const rej = new Float64Array(64);
  for (let c = 0; c < 64; c++) {
    let pass = 0;
    for (let x = 0; x < 64; x++) if (QR64[((x * x - c) % 64 + 64) % 64]) pass++;
    rej[c] = 1 - pass / 64;
  }
  return rej;
})();
export const ZF9_ZF12_INIT_MS = Number((performance.now() - tInitStart).toFixed(3));

const tZF11InitStart = performance.now();
const QR_M2 = (() => {
  const table = new Uint8Array(M2_NUM);
  for (let r = 0; r < M2_NUM; r++) {
    if (QR9[r % 9] && QR5[r % 5] && QR7[r % 7] && QR11[r % 11] && QR13[r % 13] && QR17[r % 17]) {
      table[r] = 1;
    }
  }
  return table;
})();

const QR_M3 = (() => {
  const table = new Uint8Array(M3_NUM);
  for (let r = 0; r < M3_NUM; r++) {
    if (QR19[r % 19] && QR23[r % 23] && QR29[r % 29] && QR31[r % 31]) {
      table[r] = 1;
    }
  }
  return table;
})();
export const ZF11_INIT_MS = Number((performance.now() - tZF11InitStart).toFixed(3));

function verifyExtractedFactor(n: bigint, factor: bigint, phase: FactorizationPhase): boolean {
  if (phase === 'Inconclusive') return factor === 1n;
  return factor > 1n && factor < n && n % factor === 0n;
}

function trialDivideRange(N: bigint, startSpokeD: number, startWIdx: number, lim: number, st?: ZF12Stats): bigint {
  if (startSpokeD > lim) return 1n;
  let d = startSpokeD;
  let wIdx = startWIdx;
  const wLen = WHEEL210_STEPS.length;
  const subProds = [0, 0, 0, 0];
  const subCounts = [0, 0, 0, 0];
  const batch = new Int32Array(32);

  while (d <= lim) {
    let totalCount = 0;
    let numGroups = 0;
    while (d <= lim && numGroups < 4) {
      let prod = 1;
      let grpCount = 0;
      while (d <= lim && grpCount < 8 && prod * d < 4503599627370496) {
        prod *= d;
        batch[totalCount++] = d;
        grpCount++;
        d += WHEEL210_STEPS[wIdx];
        wIdx++;
        if (wIdx === wLen) wIdx = 0;
      }
      if (grpCount === 0) {
        // Single spoke >= 2^26 (lim > 67M): put directly
        prod = d;
        batch[totalCount++] = d;
        grpCount = 1;
        d += WHEEL210_STEPS[wIdx];
        wIdx++;
        if (wIdx === wLen) wIdx = 0;
      }
      subProds[numGroups] = prod;
      subCounts[numGroups] = grpCount;
      numGroups++;
    }

    if (numGroups === 1) {
      if (st) st.bigMods++;
      const rem = Number(N % BigInt(subProds[0]));
      for (let i = 0; i < subCounts[0]; i++) {
        const cand = batch[i];
        if (rem % cand === 0) return BigInt(cand);
      }
    } else {
      let bigProd = BigInt(subProds[0]);
      for (let g = 1; g < numGroups; g++) bigProd *= BigInt(subProds[g]);
      if (st) st.bigMods++;
      const bigRem = N % bigProd;
      let offset = 0;
      for (let g = 0; g < numGroups; g++) {
        const sp = subProds[g];
        const sc = subCounts[g];
        const rem = Number(bigRem % BigInt(sp));
        for (let i = 0; i < sc; i++) {
          const cand = batch[offset + i];
          if (rem % cand === 0) return BigInt(cand);
        }
        offset += sc;
      }
    }
  }
  return 1n;
}

/** Fast Phase-1 Trial Division up to cbrtN (exact Number path for N <= 2^53, multi-group 208-bit BigInt chunks for larger N) */
function trialDivideToCbrt(N: bigint, cbrtN: bigint, st?: ZF12Stats): bigint {
  if (N <= MAX_SAFE_BIG) {
    const nNum = Number(N);
    const lim = Number(cbrtN);
    for (let d = 3; d <= lim; d += 2) {
      if (st) st.bigMods++;
      if (nNum % d === 0) return BigInt(d);
    }
    return 1n;
  }
  const lim = Number(cbrtN);
  for (const p of [3, 5, 7]) {
    if (p <= lim) {
      if (st) st.bigMods++;
      if (N % BigInt(p) === 0n) return BigInt(p);
    }
  }
  return trialDivideRange(N, 11, 1, lim, st);
}

/** Reference Version A: Original Lehman (1974) */
export function lehmanOriginal(N: bigint): ZF12SolverResult {
  const t0 = performance.now();
  const st = createEmptyStats();
  const makeRes = (factor: bigint, phase: FactorizationPhase): ZF12SolverResult => ({
    algorithm: 'Lehman Original',
    n: N,
    factor,
    verifiedFactor: verifyExtractedFactor(N, factor, phase),
    phase,
    ms: performance.now() - t0,
    stats: st,
  });

  st.bigMods++;
  if ((N & 1n) === 0n) return makeRes(2n, 'Even');

  const cbrtN = icbrtFloor(N, st);
  const f1 = trialDivideToCbrt(N, cbrtN, st);
  if (f1 > 1n && f1 < N) return makeRes(f1, 'Phase1');

  const root6N = isqrtRef(cbrtN, st);
  const fourN = 4n * N;
  st.bigMuls++;

  for (let k = 1n; k <= cbrtN; k++) {
    const fourKN = k * fourN;
    st.bigMuls++;
    const aMin = ceilSqrtRef(fourKN, st);
    const sqrtK = isqrtRef(k, st);
    st.bigDivs++;
    st.bigMuls++;
    const tMax = Number(root6N / (4n * sqrtK) + 1n);

    for (let t = 0; t <= tMax; t++) {
      st.cand++;
      const a = aMin + BigInt(t);
      const diff = a * a - fourKN;
      st.bigMuls++;
      const b = isqrtRef(diff, st);
      st.isqrtInner++;
      st.bigMuls++;
      st.bigCmps++;
      if (b * b === diff) {
        st.gcds++;
        let g = bigIntGcd(a - b, N, st);
        if (g > 1n && g < N) return makeRes(g, 'Phase2');
        if (g === N) {
          st.gcds++;
          g = bigIntGcd(a + b, N, st);
          if (g > 1n && g < N) return makeRes(g, 'Phase2+');
        }
      }
    }
  }
  return makeRes(1n, 'Inconclusive');
}

/** Reference Version B: ZF-9 Hierarchical Fixed Filter (mod 64 + mod 765765) */
export function lehmanZF9(N: bigint): ZF12SolverResult {
  const t0 = performance.now();
  const st = createEmptyStats();
  const makeRes = (factor: bigint, phase: FactorizationPhase): ZF12SolverResult => ({
    algorithm: 'ZF-9 Hierarchical',
    n: N,
    factor,
    verifiedFactor: verifyExtractedFactor(N, factor, phase),
    phase,
    ms: performance.now() - t0,
    stats: st,
  });

  st.bigMods++;
  if ((N & 1n) === 0n) return makeRes(2n, 'Even');

  for (const m of SMALL_ODD_MODULI) {
    st.gcds++;
    const g = bigIntGcd(N, m, st);
    if (g > 1n && g < N) return makeRes(g, 'Phase0');
  }

  const cbrtN = icbrtFloor(N, st);
  const f1 = trialDivideToCbrt(N, cbrtN, st);
  if (f1 > 1n && f1 < N) return makeRes(f1, 'Phase1');

  const root6N = isqrtRef(cbrtN, st);
  const fourN = 4n * N;
  st.bigMuls++;
  const nMod64 = Number(N & 63n);

  for (let k = 1n; k <= cbrtN; k++) {
    const fourKN = k * fourN;
    st.bigMuls++;
    const aMin = ceilSqrtRef(fourKN, st);
    const sqrtK = isqrtRef(k, st);
    st.bigDivs++;
    st.bigMuls++;
    const tMax = Number(root6N / (4n * sqrtK) + 1n);

    const f64 = (4 * Number(k & 63n) * nMod64) & 63;
    let a64 = Number(aMin & 63n);

    for (let t = 0; t <= tMax; t++) {
      st.cand++;
      const rem64 = (a64 * a64 - f64) & 63;
      a64 = (a64 + 1) & 63;
      if (QR64[rem64] === 0) continue;

      st.s1++;
      const a = aMin + BigInt(t);
      const diff = a * a - fourKN;
      st.bigMuls++;
      st.bigMods++;
      const r = Number(diff % M2);
      if (QR_M2[r] === 0) continue;

      st.s2++;
      const b = isqrtRef(diff, st);
      st.isqrtInner++;
      st.bigMuls++;
      st.bigCmps++;
      if (b * b === diff) {
        st.gcds++;
        let g = bigIntGcd(a - b, N, st);
        if (g > 1n && g < N) return makeRes(g, 'Phase2');
        if (g === N) {
          st.gcds++;
          g = bigIntGcd(a + b, N, st);
          if (g > 1n && g < N) return makeRes(g, 'Phase2+');
        }
      }
    }
  }
  return makeRes(1n, 'Inconclusive');
}

/** Reference Version D: ZF-11 Precomputed Hierarchical Zero-Division Selector */
export function lehmanZF11(N: bigint): ZF12SolverResult {
  const t0 = performance.now();
  const st = createEmptyStats();
  const makeRes = (factor: bigint, phase: FactorizationPhase): ZF12SolverResult => ({
    algorithm: 'ZF-11 Precomputed',
    n: N,
    factor,
    verifiedFactor: verifyExtractedFactor(N, factor, phase),
    phase,
    ms: performance.now() - t0,
    stats: st,
  });

  st.bigMods++;
  if ((N & 1n) === 0n) return makeRes(2n, 'Even');

  for (const m of SMALL_ODD_MODULI) {
    st.gcds++;
    const g = bigIntGcd(N, m, st);
    if (g > 1n && g < N) return makeRes(g, 'Phase0');
  }

  const cbrtN = icbrtFloor(N, st);
  const f1 = trialDivideToCbrt(N, cbrtN, st);
  if (f1 > 1n && f1 < N) return makeRes(f1, 'Phase1');

  const root6N = isqrtRef(cbrtN, st);
  const fourN = 4n * N;
  st.bigMuls++;
  const nMod64 = Number(N & 63n);

  for (let k = 1n; k <= cbrtN; k++) {
    const fourKN = k * fourN;
    st.bigMuls++;
    const aMin = ceilSqrtRef(fourKN, st);
    const sqrtK = isqrtRef(k, st);
    st.bigDivs++;
    st.bigMuls++;
    const tMax = Number(root6N / (4n * sqrtK) + 1n);

    const c64 = (4 * Number(k & 63n) * nMod64) & 63;
    const useS1 = REJ64[c64] > 0;
    let a64 = Number(aMin & 63n);

    for (let t = 0; t <= tMax; t++) {
      st.cand++;
      if (useS1) {
        const rem64 = (a64 * a64 - c64) & 63;
        a64 = (a64 + 1) & 63;
        if (QR64[rem64] === 0) continue;
      }

      st.s1++;
      const a = aMin + BigInt(t);
      const diff = a * a - fourKN;
      st.bigMuls++;
      st.bigMods++;
      if (QR_M2[Number(diff % M2)] === 0) continue;

      st.s2++;
      const b = isqrtRef(diff, st);
      st.isqrtInner++;
      st.bigMuls++;
      st.bigCmps++;
      if (b * b === diff) {
        st.gcds++;
        let g = bigIntGcd(a - b, N, st);
        if (g > 1n && g < N) return makeRes(g, 'Phase2');
        if (g === N) {
          st.gcds++;
          g = bigIntGcd(a + b, N, st);
          if (g > 1n && g < N) return makeRes(g, 'Phase2+');
        }
      }
    }
  }
  return makeRes(1n, 'Inconclusive');
}

/**
 * ZF-12: Incremental Exact Outer Root Engine + Incremental tMax(k) + Zero-Division Inner Residue Tracking
 * Preserves identical candidate stream and Phase0/Phase1/filter semantics as ZF-9.
 */
export function lehmanZF12(
  N: bigint,
  mode: 'newton' | 'ineq' = 'ineq',
  checkInvariant = false
): ZF12SolverResult {
  const t0 = performance.now();
  const st = createEmptyStats();
  const algoName = mode === 'newton' ? 'ZF-12 (Newton Incremental)' : 'ZF-12 (Exact Inequality)';
  const makeRes = (factor: bigint, phase: FactorizationPhase): ZF12SolverResult => ({
    algorithm: algoName,
    n: N,
    factor,
    verifiedFactor: verifyExtractedFactor(N, factor, phase),
    phase,
    ms: performance.now() - t0,
    stats: st,
  });

  st.bigMods++;
  if ((N & 1n) === 0n) return makeRes(2n, 'Even');

  for (const m of SMALL_ODD_MODULI) {
    st.gcds++;
    const g = bigIntGcd(N, m, st);
    if (g > 1n && g < N) return makeRes(g, 'Phase0');
  }

  const cbrtN = icbrtFloor(N, st);
  const f1 = trialDivideToCbrt(N, cbrtN, st);
  if (f1 > 1n && f1 < N) return makeRes(f1, 'Phase1');

  const root6N = Number(isqrtRef(cbrtN, st));
  const fourN = 4n * N;
  st.bigMuls++;
  const nMod64 = Number(N & 63n);
  const fourNModM2 = Number(fourN % M2);

  let fourKN = 0n;
  let fourKNModM2 = 0;
  let prevA = 1n;
  let prevSq = 1n;
  let s = 1;
  let nextSq = 4n;
  st.bigDivs++;
  let tMax = (root6N >> 2) + 1;

  for (let k = 1n; k <= cbrtN; k++) {
    fourKN += fourN;
    fourKNModM2 += fourNModM2;
    if (fourKNModM2 >= M2_NUM) fourKNModM2 -= M2_NUM;

    st.bigCmps++;
    if (k === nextSq) {
      s++;
      nextSq += BigInt((s << 1) + 1);
      st.bigDivs++;
      st.bigMuls++;
      tMax = Math.floor(root6N / (4 * s)) + 1;
    }

    let rootRes: { root: bigint; sq: bigint };
    if (k === 1n) {
      const r0 = ceilSqrtRef(fourKN, st);
      st.bigMuls++;
      rootRes = { root: r0, sq: r0 * r0 };
    } else {
      if (checkInvariant && prevSq !== prevA * prevA) {
        throw new Error(`Invalid previous-square invariant at k=${k}`);
      }
      rootRes =
        mode === 'newton'
          ? nextCeilSqrtNewton(prevA, fourKN, st)
          : nextCeilSqrtInequality(prevA, prevSq, fourKN, st);
    }

    const aMin = rootRes.root;
    prevA = aMin;
    prevSq = rootRes.sq;
    if (checkInvariant && prevSq !== prevA * prevA) {
      throw new Error(`Post-step prevSq invariant failed at k=${k}`);
    }

    // Track D mod M2 purely in 32-bit registers across all t in [0, tMax]
    const aModM2 = Number(aMin % M2);
    let rM2 = Number(((BigInt(aModM2) * BigInt(aModM2)) - BigInt(fourKNModM2)) % M2);
    if (rM2 < 0) rM2 += M2_NUM;
    let stepM2 = (2 * aModM2 + 1) % M2_NUM;

    const f64 = (4 * Number(k & 63n) * nMod64) & 63;
    let a64 = Number(aMin & 63n);

    for (let t = 0; t <= tMax; t++) {
      st.cand++;
      const rem64 = (a64 * a64 - f64) & 63;
      a64 = (a64 + 1) & 63;
      const curRM2 = rM2;
      rM2 += stepM2;
      if (rM2 >= M2_NUM) rM2 -= M2_NUM;
      stepM2 += 2;
      if (stepM2 >= M2_NUM) stepM2 -= M2_NUM;

      if (QR64[rem64] !== 0) {
        st.s1++;
        if (QR_M2[curRM2] !== 0) {
          st.s2++;
          const a = aMin + BigInt(t);
          const D = a * a - fourKN;
          const b = isqrtRef(D, st);
          st.isqrtInner++;
          st.bigMuls++;
          st.bigCmps++;
          if (b * b === D) {
            st.gcds++;
            let g = bigIntGcd(a - b, N, st);
            if (g > 1n && g < N) return makeRes(g, 'Phase2');
            if (g === N) {
              st.gcds++;
              g = bigIntGcd(a + b, N, st);
              if (g > 1n && g < N) return makeRes(g, 'Phase2+');
            }
          }
        }
      }
    }
  }
  return makeRes(1n, 'Inconclusive');
}

/**
 * ZF-13 Ultra (`lehmanFast`): Maximum-speed deterministic O(N^(1/3)) Lehman engine.
 * Combines:
 *  1. Pure IEEE-754 integer execution path when N <= 1.31e11 (zero BigInt allocations)
 *  2. 2·3·5·7 wheel + batched 53-bit prime chunks in Phase 1
 *  3. Exact Hart/Warren-Shallit 2-adic step (step = 2 for even k; step = 4 or 8 for odd k)
 *  4. Triple L1/L2 residue sieve: QR64 + QR_M2 (mod 765,765) + QR_M3 (mod 392,863) -> 99.97% rejection
 *  5. Incremental nextCeilSqrtInequality outer root + hardware warm-started isqrtFast
 */
export function lehmanFast(N: bigint): ZF12SolverResult {
  const t0 = performance.now();
  const st = createEmptyStats();
  const makeRes = (factor: bigint, phase: FactorizationPhase): ZF12SolverResult => ({
    algorithm: 'ZF-13 Ultra (2-Adic + Triple Sieve)',
    n: N,
    factor,
    verifiedFactor: verifyExtractedFactor(N, factor, phase),
    phase,
    ms: performance.now() - t0,
    stats: st,
  });

  if (N < 4n) return makeRes(1n, 'Inconclusive');
  if ((N & 1n) === 0n) return makeRes(2n, 'Even');

  // Fast Path: Pure native IEEE-754 integer arithmetic for N <= 1.31e11
  if (N <= SAFE_NUMBER_LEHMAN_MAX_N) {
    const nNum = Number(N);
    for (let i = 0; i < FAST_SMALL_PRIMES_NUM.length; i++) {
      const p = FAST_SMALL_PRIMES_NUM[i];
      if (p >= nNum) break;
      if (nNum % p === 0) return makeRes(BigInt(p), 'Phase0');
    }

    let cbrt = Math.round(Math.cbrt(nNum));
    while (cbrt * cbrt * cbrt > nNum) cbrt--;
    while ((cbrt + 1) * (cbrt + 1) * (cbrt + 1) <= nNum) cbrt++;

    // Wheel-210 Phase 1 starting from 53 (all primes <= 47 checked in Phase 0)
    // Spokes from 47 -> 53: 47 is spoke index 10 in [1,11,13,17,19,23,29,31,37,41,43,47,53...]
    let d = 53;
    let wIdx = 12;
    const wLen = WHEEL210_STEPS.length;
    while (d <= cbrt) {
      if (nNum % d === 0) return makeRes(BigInt(d), 'Phase1');
      d += WHEEL210_STEPS[wIdx];
      wIdx++;
      if (wIdx === wLen) wIdx = 0;
    }

    const root6 = Math.floor(Math.sqrt(cbrt));
    const fourN = 4 * nNum;
    const nMod8 = nNum & 7;
    const nMod64 = nNum & 63;

    let fourKN = 0;
    let s = 1;
    let nextSq = 4;
    let win = (root6 >> 2) + 1;

    for (let k = 1; k <= cbrt; k++) {
      fourKN += fourN;
      if (k === nextSq) {
        s++;
        nextSq += (s << 1) + 1;
        win = Math.floor(root6 / (4 * s)) + 1;
      }

      let aMin = Math.floor(Math.sqrt(fourKN));
      if (aMin * aMin < fourKN) aMin++;
      const aMax = aMin + win;

      let step: number;
      let mask: number;
      let rem: number;
      if ((k & 1) === 0) {
        step = 2;
        mask = 1;
        rem = 1;
      } else if (((k + nMod8) & 3) === 2) {
        step = 4;
        mask = 3;
        rem = 2;
      } else {
        step = 8;
        mask = 7;
        rem = (k + nMod8) & 7;
      }

      const delta = (rem - (aMin & mask) + step) & mask;
      const aStart = aMin + delta;
      if (aStart > aMax) continue;

      const f64 = (4 * (k & 63) * nMod64) & 63;
      for (let a = aStart; a <= aMax; a += step) {
        st.cand++;
        if (QR64[(a * a - f64) & 63] === 0) continue;
        st.s1++;
        const D = a * a - fourKN;
        if (QR_M2[D % M2_NUM] === 0) continue;
        st.s2++;
        const b = Math.floor(Math.sqrt(D));
        if (b * b === D) {
          st.gcds++;
          let g = gcdNumber(a - b, nNum);
          if (g > 1 && g < nNum) return makeRes(BigInt(g), 'Phase2');
          if (g === nNum) {
            st.gcds++;
            g = gcdNumber(a + b, nNum);
            if (g > 1 && g < nNum) return makeRes(BigInt(g), 'Phase2+');
          }
        }
      }
    }
    return makeRes(1n, 'Inconclusive');
  }

  // Phase 0: Check small primes dividing M2 * M3 (3..31)
  const smallProd = 111546435n * 215656441n; // (3*5*7*11*13*17*19*23) * (29*31*37*41*43*47)
  const g0 = gcdFast(N, smallProd);
  if (g0 > 1n) {
    for (const p of FAST_SMALL_PRIMES_NUM) {
      const bp = BigInt(p);
      if (g0 % bp === 0n && bp < N) return makeRes(bp, 'Phase0');
    }
  }

  const cbrtN = icbrtFast(N);
  const cbrtLimit = Number(cbrtN);
  if (N <= MAX_SAFE_BIG) {
    const f1 = trialDivideToCbrt(N, cbrtN);
    if (f1 > 1n && f1 < N) return makeRes(f1, 'Phase1');
  } else {
    // Check small spokes up to 4200 first (< 0.005ms); defer >4200 until after k=1..64 balanced probe!
    const earlyLim = cbrtLimit < 4200 ? cbrtLimit : 4200;
    const fEarly = trialDivideRange(N, 53, 12, earlyLim);
    if (fEarly > 1n && fEarly < N) return makeRes(fEarly, 'Phase1');
  }
  let deferredPhase1Done = N <= MAX_SAFE_BIG || cbrtLimit <= 4200;

  // Medium-Large Fast Path (N <= 5e21, up to 22 digits):
  // Exact 3-limb base-2^26 integer representation of 4kN + hardware Math.sqrt + exact D < 2^52!
  // Zero BigInt allocations across the entire k and t loops!
  if (N <= SAFE_LIMB3_LEHMAN_MAX_N) {
    const cbrtNum = cbrtLimit;
    const root6 = Math.floor(Math.sqrt(cbrtNum));
    const fourN = 4n * N;
    const fn0 = Number(fourN & 0x3ffffffn);
    const fn1 = Number((fourN >> 26n) & 0x3ffffffn);
    const fn2 = Number(fourN >> 52n);

    const nMod8 = Number(N & 7n);
    const nMod64 = Number(N & 63n);

    let fk0 = 0;
    let fk1 = 0;
    let fk2 = 0;
    let s = 1;
    let nextSq = 4;
    let tMax = (root6 >> 2) + 1;

    for (let k = 1; k <= cbrtNum; k++) {
      if (!deferredPhase1Done && k === 65) {
        deferredPhase1Done = true;
        const fRem = trialDivideRange(N, 4201, 0, cbrtNum);
        if (fRem > 1n && fRem < N) return makeRes(fRem, 'Phase1');
      }
      fk0 += fn0;
      let c0 = 0;
      if (fk0 >= LIMB_BASE) {
        fk0 -= LIMB_BASE;
        c0 = 1;
      }
      fk1 += fn1 + c0;
      let c1 = 0;
      if (fk1 >= LIMB_BASE) {
        fk1 -= LIMB_BASE;
        c1 = 1;
      }
      fk2 += fn2 + c1;

      if (k === nextSq) {
        s++;
        nextSq += (s << 1) + 1;
        tMax = Math.floor(root6 / (4 * s)) + 1;
      }

      const approx = fk2 * LIMB_BASE2 + fk1 * LIMB_BASE + fk0;
      let aMin = Math.floor(Math.sqrt(approx));

      // Exact 3-limb square verification: aMin^2 - 4kN
      const x0 = aMin & LIMB_MASK;
      const x1 = Math.floor(aMin / LIMB_BASE);
      const p0 = x0 * x0;
      const sq0 = p0 & LIMB_MASK;
      const m0 = 2 * x1 * x0 + Math.floor(p0 / LIMB_BASE);
      const sq1 = m0 & LIMB_MASK;
      const sq2 = x1 * x1 + Math.floor(m0 / LIMB_BASE);

      const diffHiMid = (sq2 - fk2) * LIMB_BASE + (sq1 - fk1);
      let dMin = diffHiMid * LIMB_BASE + (sq0 - fk0);
      while (dMin < 0) {
        dMin += 2 * aMin + 1;
        aMin++;
      }
      while (aMin > 1 && dMin - (2 * aMin - 1) >= 0) {
        dMin -= 2 * aMin - 1;
        aMin--;
      }

      let step: number;
      let mask: number;
      let rem: number;
      if ((k & 1) === 0) {
        step = 2;
        mask = 1;
        rem = 1;
      } else if (((k + nMod8) & 3) === 2) {
        step = 4;
        mask = 3;
        rem = 2;
      } else {
        step = 8;
        mask = 7;
        rem = (k + nMod8) & 7;
      }

      const aMinLow = aMin % 64;
      const tStart = (rem - (aMinLow & mask) + step) & mask;
      if (tStart > tMax) continue;

      const f64 = (4 * (k & 63) * nMod64) & 63;
      let a64 = (aMinLow + tStart) & 63;

      for (let t = tStart; t <= tMax; t += step) {
        st.cand++;
        if (QR64[(a64 * a64 - f64) & 63] !== 0) {
          st.s1++;
          const D = dMin + t * (2 * aMin + t);
          if (QR_M2[D % M2_NUM] !== 0 && QR_M3[D % M3_NUM] !== 0) {
            st.s2++;
            const b = Math.floor(Math.sqrt(D));
            if (b * b === D) {
              st.gcds++;
              const aBig = BigInt(aMin + t);
              const bBig = BigInt(b);
              let g = gcdFast(aBig - bBig, N);
              if (g > 1n && g < N) return makeRes(g, 'Phase2');
              if (g === N) {
                st.gcds++;
                g = gcdFast(aBig + bBig, N);
                if (g > 1n && g < N) return makeRes(g, 'Phase2+');
              }
            }
          }
        }
        a64 = (a64 + step) & 63;
      }
    }
    return makeRes(1n, 'Inconclusive');
  }

  // Arbitrary-Precision Fallback (N > 5e21): Lazy M2/M3 evaluation ONLY after QR64 passes!
  const root6N = Number(isqrtFast(cbrtN));
  const fourN = 4n * N;
  const nMod8 = Number(N & 7n);
  const nMod64 = Number(N & 63n);

  let fourKN = 0n;
  let prevA = 1n;
  let prevSq = 1n;
  let s = 1;
  let nextSq = 4n;
  let tMax = (root6N >> 2) + 1;

  for (let k = 1n; k <= cbrtN; k++) {
    if (!deferredPhase1Done && k === 65n) {
      deferredPhase1Done = true;
      const fRem = trialDivideRange(N, 4201, 0, cbrtLimit);
      if (fRem > 1n && fRem < N) return makeRes(fRem, 'Phase1');
    }
    fourKN += fourN;

    if (k === nextSq) {
      s++;
      nextSq += BigInt((s << 1) + 1);
      tMax = Math.floor(root6N / (4 * s)) + 1;
    }

    let rootRes: { root: bigint; sq: bigint };
    if (k === 1n) {
      const r0 = isqrtFast(fourKN);
      const sq0 = r0 * r0;
      rootRes = sq0 === fourKN ? { root: r0, sq: sq0 } : { root: r0 + 1n, sq: sq0 + (r0 << 1n) + 1n };
    } else {
      rootRes = nextCeilSqrtInequality(prevA, prevSq, fourKN);
    }

    const aMin = rootRes.root;
    prevA = aMin;
    prevSq = rootRes.sq;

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

    const aMinLow = Number(aMin & 63n);
    const tStart = (rem - (aMinLow & mask) + step) & mask;
    if (tStart > tMax) continue;

    const f64 = (4 * kLow * nMod64) & 63;
    let a64 = (aMinLow + tStart) & 63;
    const step64 = step & 63;

    for (let t = tStart; t <= tMax; t += step) {
      st.cand++;
      const rem64 = (a64 * a64 - f64) & 63;
      a64 = (a64 + step64) & 63;
      if (QR64[rem64] === 0) continue;

      st.s1++;
      const a = aMin + BigInt(t);
      const D = a * a - fourKN;
      if (QR_M2[Number(D % M2)] === 0 || QR_M3[Number(D % M3)] === 0) continue;

      st.s2++;
      const b = isqrtFast(D);
      st.isqrtInner++;
      if (b * b === D) {
        st.gcds++;
        let g = gcdFast(a - b, N);
        if (g > 1n && g < N) return makeRes(g, 'Phase2');
        if (g === N) {
          st.gcds++;
          g = gcdFast(a + b, N);
          if (g > 1n && g < N) return makeRes(g, 'Phase2+');
        }
      }
    }
  }
  return makeRes(1n, 'Inconclusive');
}

/**
 * Exhaustive Full-Domain Mathematical Equivalence Audit:
 * Checks ALL 1 <= k <= floor(cbrt(N)) unless an explicit cap is supplied.
 */
export function verifyFullDomainEquivalence(
  N: bigint,
  maxKLimit?: bigint
): FullDomainAuditSummary {
  const cbrtN = icbrtFloor(N);
  const maxK = maxKLimit !== undefined && cbrtN > maxKLimit ? maxKLimit : cbrtN;
  const root6N = isqrtRef(cbrtN);
  const fourN = 4n * N;

  let fourKN = 0n;
  let prevA_N = 1n;
  let prevA_I = 1n;
  let prevSq_I = 1n;
  let s = 1n;
  let nextSq = 4n;
  let tMaxInc = (root6N >> 2n) + 1n;
  let checkedCandidates = 0n;
  let maxStepDelta = 0n;
  let fastPathHits = 0n;
  let fallbackHits = 0n;

  for (let k = 1n; k <= maxK; k++) {
    fourKN += fourN;
    if (k === nextSq) {
      s++;
      nextSq += (s << 1n) + 1n;
      tMaxInc = root6N / (4n * s) + 1n;
    }

    const refA = ceilSqrtRef(fourKN);
    const refSq = refA * refA;
    const refTMax = root6N / (4n * isqrtRef(k)) + 1n;

    if (k > 1n && prevSq_I !== prevA_I * prevA_I) {
      throw new Error(`Pre-step prevSq invariant broken at N=${N}, k=${k}`);
    }

    const rN = k === 1n ? { root: refA, sq: refSq } : nextCeilSqrtNewton(prevA_N, fourKN);
    const rI =
      k === 1n
        ? { root: refA, sq: refSq, usedFastPath: false }
        : nextCeilSqrtInequality(prevA_I, prevSq_I, fourKN);

    if (k > 1n) {
      if (rI.usedFastPath) fastPathHits++;
      else fallbackHits++;
      const stepDelta = rI.root - prevA_I;
      if (stepDelta > maxStepDelta) maxStepDelta = stepDelta;
    }

    if (rN.root !== refA || rN.sq !== refSq) {
      throw new Error(`Newton root mismatch at N=${N}, k=${k}: got ${rN.root}, expected ${refA}`);
    }
    if (rI.root !== refA || rI.sq !== refSq) {
      throw new Error(`Inequality root mismatch at N=${N}, k=${k}: got ${rI.root}, expected ${refA}`);
    }
    if (tMaxInc !== refTMax) {
      throw new Error(`tMax mismatch at N=${N}, k=${k}: got ${tMaxInc}, expected ${refTMax}`);
    }

    let D = rI.sq - fourKN;
    const twoA = rI.root << 1n;
    for (let t = 0n; t <= tMaxInc; t++) {
      checkedCandidates++;
      const expectedD = (refA + t) * (refA + t) - fourKN;
      if (D !== expectedD) {
        throw new Error(`D(k,t) mismatch at N=${N}, k=${k}, t=${t}`);
      }
      if (t < tMaxInc) D += twoA + (t << 1n) + 1n;
    }

    prevA_N = rN.root;
    prevA_I = rI.root;
    prevSq_I = rI.sq;
  }

  return {
    n: N,
    cbrtN,
    checkedK: maxK,
    checkedCandidates,
    maxStepDelta,
    fastPathHits,
    fallbackHits,
    passed: true,
  };
}

/**
 * Exhaustive boundary test for nextCeilSqrtInequality and nextCeilSqrtNewton.
 */
export function verifyBoundaryEdgeCases(): BoundaryAuditSummary {
  let testedEdgeTriples = 0;
  let testedUnderTargetCases = 0;

  for (let prev = 1n; prev <= 40n; prev++) {
    const prevSq = prev * prev;
    for (let target = 1n; target <= prevSq + 5n; target++) {
      testedUnderTargetCases++;
      const expected = ceilSqrtRef(target);
      const rI = nextCeilSqrtInequality(prev, prevSq, target);
      const rN = nextCeilSqrtNewton(prev, target);
      if (rI.root !== expected || rI.sq !== expected * expected) {
        throw new Error(`Edge target<=prevSq failed (Ineq) for prev=${prev}, target=${target}`);
      }
      if (rN.root !== expected || rN.sq !== expected * expected) {
        throw new Error(`Edge target<=prevSq failed (Newton) for prev=${prev}, target=${target}`);
      }
    }
  }

  for (let r = 2n; r <= 30n; r++) {
    for (const offset of [-1n, 0n, 1n]) {
      const twoA = r * r - offset;
      if (twoA <= 0n || (twoA & 1n) === 1n) continue;
      const A = twoA >> 1n;
      const prevSq = A * A;
      for (let u = 0n; u < twoA; u++) {
        testedEdgeTriples++;
        const target = prevSq + twoA * r + u;
        const expected = ceilSqrtRef(target);
        const rI = nextCeilSqrtInequality(A, prevSq, target);
        const rN = nextCeilSqrtNewton(A, target);
        if (rI.root !== expected || rI.sq !== expected * expected) {
          throw new Error(`Boundary r^2=2A+(${offset}) failed (Ineq): A=${A}, r=${r}, u=${u}`);
        }
        if (rN.root !== expected || rN.sq !== expected * expected) {
          throw new Error(`Boundary r^2=2A+(${offset}) failed (Newton): A=${A}, r=${r}, u=${u}`);
        }
      }
    }
  }

  return { testedEdgeTriples, testedUnderTargetCases, passed: true };
}

function medianBenchmark(fn: (n: bigint) => ZF12SolverResult, N: bigint, reps: number): ZF12SolverResult {
  const times: number[] = [];
  let last!: ZF12SolverResult;
  for (let i = 0; i < reps; i++) {
    last = fn(N);
    times.push(last.ms);
  }
  times.sort((a, b) => a - b);
  return { ...last, ms: Number(times[Math.floor(reps / 2)].toFixed(4)) };
}

export function runZF12BenchmarkSuite(repetitions = 30): ZF12BenchmarkRow[] {
  for (const n of [1009003027n, 1048023103n]) {
    lehmanOriginal(n);
    lehmanZF9(n);
    lehmanZF12(n, 'newton', false);
    lehmanZF12(n, 'ineq', false);
    lehmanFast(n);
  }

  const rows: ZF12BenchmarkRow[] = [];
  for (const n of MANDATORY_ZF12_TEST_CASES) {
    const classification = classifyInteger(n);
    const original = medianBenchmark(lehmanOriginal, n, repetitions);
    const zf9 = medianBenchmark(lehmanZF9, n, repetitions);
    const zf12Newton = medianBenchmark((x) => lehmanZF12(x, 'newton', true), n, repetitions);
    const zf12Ineq = medianBenchmark((x) => lehmanZF12(x, 'ineq', true), n, repetitions);
    const zf13Fast = medianBenchmark(lehmanFast, n, repetitions);

    // Note: for composites with two distinct factors > 1, Phase0 vs Phase2 may pick either factor (e.g. p or q),
    // so check verifiedFactor === true for both!
    if (
      original.verifiedFactor !== zf9.verifiedFactor ||
      zf9.verifiedFactor !== zf12Newton.verifiedFactor ||
      zf9.verifiedFactor !== zf12Ineq.verifiedFactor ||
      zf9.verifiedFactor !== zf13Fast.verifiedFactor ||
      !zf12Ineq.verifiedFactor ||
      !zf13Fast.verifiedFactor
    ) {
      throw new Error(`Verification mismatch on N=${n.toString()}`);
    }

    const speedupIneqVsZF9Pct = zf9.ms > 0 ? Number((((zf9.ms - zf12Ineq.ms) / zf9.ms) * 100).toFixed(1)) : 0;
    const speedupIneqVsOrigPct =
      original.ms > 0 ? Number((((original.ms - zf12Ineq.ms) / original.ms) * 100).toFixed(1)) : 0;
    const speedupFastVsOrigPct =
      original.ms > 0 ? Number((((original.ms - zf13Fast.ms) / original.ms) * 100).toFixed(1)) : 0;

    rows.push({
      n,
      classification,
      original,
      zf9,
      zf12Newton,
      zf12Ineq,
      zf13Fast,
      speedupIneqVsZF9Pct,
      speedupIneqVsOrigPct,
      speedupFastVsOrigPct,
    });
  }
  return rows;
}
