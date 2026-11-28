/**
 * High-Speed Self-Initializing Quadratic Sieve (SIQS / HGS Engine)
 * Features:
 * - Knuth-Schroeppel spectral multiplier selection + A1 subspace polynomial tie-breaking
 * - Multiple polynomials Q(x) = ((Ax + B)^2 - kN) / A with O(|FB|) Gray-code root switching
 * - 32KB L1-cache block sieving via native WebAssembly v128 SIMD (`sieveBlockSIMD`)
 * - Pure 32-bit integer root-congruence hit filtering before any BigInt division
 * - 1LP + 2LP Large Prime Cycle Graph (Union-Find Spanning Tree + native Wasm i64 SQUFOF64 splitting)
 * - Iterative Singleton Purge + Dual GF(2) Solver:
 *   * 64-bit word-packed Gaussian Elimination (`BigUint64Array`) for compact matrices
 *   * Montgomery 64-bit Block Lanczos over GF(2) for large sparse matrices
 */

import { createWasmFactorizationContext, squfof64Fast } from './wasmSimdKernels';
import { getA1EnergyLut } from './a1SubspaceEngine';
import { bigIntBitLength, gcdFast, isqrtFast } from './zf12LehmanEngine';

export interface SiqsProgress {
  bits: number;
  multiplierK: number;
  fbSize: number;
  sieveM: number;
  polynomialsTried: number;
  fullRelations: number;
  partial1LP: number;
  partial2LP: number;
  cyclesMerged: number;
  squfofSplits: number;
  neededRelations: number;
  relationsPerSec: number;
  wasmSimd: boolean;
}

export interface SiqsResult {
  factor: bigint;
  elapsedMs: number;
  multiplierK: number;
  fbSize: number;
  polynomialsTried: number;
  fullRelations: number;
  cyclesMerged: number;
  squfofSplits: number;
  matrixSolver: 'BitPacked-Gauss64' | 'BlockLanczos64' | 'DirectSquare';
  wasmSimd: boolean;
}

export interface SiqsOptions {
  onProgress?: (p: SiqsProgress) => void;
  shouldAbort?: () => boolean;
  maxTimeMs?: number;
  useA1Ranking?: boolean;
}

interface SmoothRelation {
  xModN: bigint;
  // Sparse factor-base prime indices with ODD exponent (index 0 = sign -1)
  oddIndices: Int32Array;
  // Full factor-base prime exponent pairs [fbIdx, count, ...] for exact square root Y mod N
  factors: Int32Array;
  extraSqrtModN: bigint; // product of large primes whose squares cancelled in cycle merge
}

interface GraphEdge {
  to: bigint;
  xModN: bigint;
  factors: Int32Array; // [fbIdx, exp, ...]
  lpValue: bigint; // large prime weight on edge (for 1LP: lp; for 2LP: lp1 * lp2? Wait: track exact LPs!)
  lps: bigint[];
}

// Sieve primes up to 350,000 once for large factor bases (up to ~260 bits)
const MAX_FB_PRIME_CANDIDATE = 350000;
const ODD_PRIMES: Int32Array = (() => {
  const comp = new Uint8Array(MAX_FB_PRIME_CANDIDATE + 1);
  const list: number[] = [];
  for (let p = 3; p <= MAX_FB_PRIME_CANDIDATE; p += 2) {
    if (!comp[p]) {
      list.push(p);
      if (p * p <= MAX_FB_PRIME_CANDIDATE) {
        for (let j = p * p; j <= MAX_FB_PRIME_CANDIDATE; j += 2 * p) comp[j] = 1;
      }
    }
  }
  return new Int32Array(list);
})();

const KS_CANDIDATES = [
  1, 2, 3, 5, 6, 7, 10, 11, 13, 14, 15, 17, 19, 21, 22, 23, 26, 29, 30, 31, 33, 34, 35, 37, 38, 39, 41, 42, 43, 46, 47,
  51, 53, 55, 57, 58, 59, 61, 62, 65, 66, 67, 69, 70, 71, 73,
];

function modPowNum(base: number, exp: number, mod: number): number {
  let res = 1;
  let b = base % mod;
  let e = exp;
  while (e > 0) {
    if (e & 1) res = Math.floor((res * b) % mod);
    b = Math.floor((b * b) % mod);
    e >>>= 1;
  }
  return res;
}

function legendreNum(aModP: number, p: number): number {
  if (aModP === 0) return 0;
  const r = modPowNum(aModP, (p - 1) >>> 1, p);
  return r === 1 ? 1 : -1;
}

/** Tonelli-Shanks modular square root: returns r in [0, p) with r^2 ≡ n (mod p) */
function tonelliShanksNum(nModP: number, p: number): number {
  if (nModP === 0) return 0;
  if ((p & 3) === 3) {
    return modPowNum(nModP, (p + 1) >>> 2, p);
  }
  if ((p & 7) === 5) {
    const v = modPowNum((2 * nModP) % p, (p - 5) >>> 3, p);
    const i = Math.floor((((2 * nModP) % p) * ((v * v) % p)) % p);
    return Math.floor((((nModP * v) % p) * ((i - 1 + p) % p)) % p);
  }
  let q = p - 1;
  let s = 0;
  while ((q & 1) === 0) {
    q >>>= 1;
    s++;
  }
  let z = 2;
  while (legendreNum(z, p) !== -1) z++;
  let m = s;
  let c = modPowNum(z, q, p);
  let t = modPowNum(nModP, q, p);
  let r = modPowNum(nModP, (q + 1) >>> 1, p);

  while (t !== 1) {
    let i = 1;
    let t2i = Math.floor((t * t) % p);
    while (t2i !== 1 && i < m) {
      t2i = Math.floor((t2i * t2i) % p);
      i++;
    }
    let b = c;
    for (let k = 0; k < m - i - 1; k++) {
      b = Math.floor((b * b) % p);
    }
    m = i;
    c = Math.floor((b * b) % p);
    t = Math.floor((t * c) % p);
    r = Math.floor((r * b) % p);
  }
  return r;
}

function modInvNum(a: number, m: number): number {
  let t = 0;
  let newT = 1;
  let r = m;
  let newR = ((a % m) + m) % m;
  while (newR !== 0) {
    const q = Math.floor(r / newR);
    const tmpT = t - q * newT;
    t = newT;
    newT = tmpT;
    const tmpR = r - q * newR;
    r = newR;
    newR = tmpR;
  }
  return t < 0 ? t + m : t;
}

function modPowBig(base: bigint, exp: bigint, mod: bigint): bigint {
  let res = 1n;
  let b = base % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) res = (res * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return res;
}

function isProbablePrime64(n: bigint): boolean {
  if (n < 2n) return false;
  if ((n & 1n) === 0n) return n === 2n;
  if (n % 3n === 0n) return n === 3n;
  if (n % 5n === 0n) return n === 5n;
  if (n % 7n === 0n) return n === 7n;

  let d = n - 1n;
  let s = 0;
  while ((d & 1n) === 0n) {
    d >>= 1n;
    s++;
  }
  for (const a of [2n, 325n, 9375n, 28178n, 450775n]) {
    const base = a % n;
    if (base === 0n) continue;
    let x = modPowBig(base, d, n);
    if (x === 1n || x === n - 1n) continue;
    let comp = true;
    for (let r = 1; r < s; r++) {
      x = (x * x) % n;
      if (x === n - 1n) {
        comp = false;
        break;
      }
    }
    if (comp) return false;
  }
  return true;
}

/** Knuth-Schroeppel Multiplier Selection */
export function selectKnuthSchroeppelMultiplier(N: bigint): number {
  let bestK = 1;
  let bestScore = -Infinity;

  for (const k of KS_CANDIDATES) {
    const kN = BigInt(k) * N;
    const mod8 = Number(kN & 7n);
    let score = -0.5 * Math.log(k);
    if (mod8 === 1) score += 2.0 * Math.LN2;
    else if (mod8 === 5) score += 1.0 * Math.LN2;
    else if ((mod8 & 1) === 1) score += 0.5 * Math.LN2;

    for (let i = 0; i < 85; i++) {
      const p = ODD_PRIMES[i];
      const rem = Number(kN % BigInt(p));
      if (rem === 0) {
        score += Math.log(p) / p;
      } else if (legendreNum(rem, p) === 1) {
        score += (2 * Math.log(p)) / (p - 1);
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestK = k;
    }
  }
  return bestK;
}

function getSiqsParams(bits: number): {
  fbTarget: number;
  halfBlocks: number; // M = halfBlocks * 32768 (sieve span = 2*M)
  lpMultiplier: number;
  enable2LP: boolean;
  sieveSkipIdx: number;
  slackBits: number;
} {
  if (bits <= 55) return { fbTarget: 65, halfBlocks: 1, lpMultiplier: 32, enable2LP: false, sieveSkipIdx: 2, slackBits: 12 };
  if (bits <= 75) return { fbTarget: 120, halfBlocks: 1, lpMultiplier: 40, enable2LP: false, sieveSkipIdx: 3, slackBits: 14 };
  if (bits <= 95) return { fbTarget: 220, halfBlocks: 1, lpMultiplier: 50, enable2LP: true, sieveSkipIdx: 4, slackBits: 19 };
  if (bits <= 115) return { fbTarget: 380, halfBlocks: 1, lpMultiplier: 64, enable2LP: true, sieveSkipIdx: 5, slackBits: 23 };
  if (bits <= 135) return { fbTarget: 650, halfBlocks: 1, lpMultiplier: 75, enable2LP: true, sieveSkipIdx: 6, slackBits: 26 };
  if (bits <= 155) return { fbTarget: 1100, halfBlocks: 1, lpMultiplier: 85, enable2LP: true, sieveSkipIdx: 7, slackBits: 29 };
  if (bits <= 175) return { fbTarget: 1650, halfBlocks: 2, lpMultiplier: 96, enable2LP: true, sieveSkipIdx: 8, slackBits: 32 };
  if (bits <= 200) return { fbTarget: 2650, halfBlocks: 2, lpMultiplier: 110, enable2LP: true, sieveSkipIdx: 9, slackBits: 36 };
  if (bits <= 230) return { fbTarget: 4600, halfBlocks: 3, lpMultiplier: 120, enable2LP: true, sieveSkipIdx: 10, slackBits: 39 };
  return { fbTarget: 7200, halfBlocks: 4, lpMultiplier: 128, enable2LP: true, sieveSkipIdx: 11, slackBits: 41 };
}

function mergeFactors(f1: Int32Array, f2: Int32Array): { factors: Int32Array; oddIndices: Int32Array } {
  const out: number[] = [];
  const odd: number[] = [];
  let i = 0;
  let j = 0;
  while (i < f1.length && j < f2.length) {
    const idx1 = f1[i];
    const idx2 = f2[j];
    if (idx1 === idx2) {
      const sum = f1[i + 1] + f2[j + 1];
      out.push(idx1, sum);
      if ((sum & 1) === 1) odd.push(idx1);
      i += 2;
      j += 2;
    } else if (idx1 < idx2) {
      out.push(idx1, f1[i + 1]);
      if ((f1[i + 1] & 1) === 1) odd.push(idx1);
      i += 2;
    } else {
      out.push(idx2, f2[j + 1]);
      if ((f2[j + 1] & 1) === 1) odd.push(idx2);
      j += 2;
    }
  }
  while (i < f1.length) {
    out.push(f1[i], f1[i + 1]);
    if ((f1[i + 1] & 1) === 1) odd.push(f1[i]);
    i += 2;
  }
  while (j < f2.length) {
    out.push(f2[j], f2[j + 1]);
    if ((f2[j + 1] & 1) === 1) odd.push(f2[j]);
    j += 2;
  }
  return { factors: new Int32Array(out), oddIndices: new Int32Array(odd) };
}

/** Spanning-Tree Union-Find Cycle Collector for 1LP (0 <-> p) and 2LP (p1 <-> p2) Partial Relations */
class LargePrimeCycleGraph {
  // parent edge for each tree node toward root of its component
  private parent = new Map<bigint, { peer: bigint; xModN: bigint; factors: Int32Array; lps: bigint[] }>();
  private compRoot = new Map<bigint, bigint>();
  private compSize = new Map<bigint, number>();

  constructor(private readonly N: bigint) {
    this.compRoot.set(0n, 0n);
    this.compSize.set(0n, 1);
  }

  private getRoot(v: bigint): bigint {
    let cur = v;
    while (true) {
      const p = this.parent.get(cur);
      if (!p) return cur;
      cur = p.peer;
    }
  }

  private pathToRoot(v: bigint, maxDepth = 10): Array<{ node: bigint; edge: { peer: bigint; xModN: bigint; factors: Int32Array; lps: bigint[] } }> | null {
    const path: Array<{ node: bigint; edge: { peer: bigint; xModN: bigint; factors: Int32Array; lps: bigint[] } }> = [];
    let cur = v;
    while (true) {
      const edge = this.parent.get(cur);
      if (!edge) break;
      path.push({ node: cur, edge });
      cur = edge.peer;
      if (path.length > maxDepth) return null;
    }
    return path;
  }

  /** Re-roots the component tree of `u` at `u` so we can hang `u -> v` */
  private rerootAt(u: bigint): void {
    const chain: Array<{ child: bigint; edge: { peer: bigint; xModN: bigint; factors: Int32Array; lps: bigint[] } }> = [];
    let cur = u;
    while (true) {
      const e = this.parent.get(cur);
      if (!e) break;
      chain.push({ child: cur, edge: e });
      cur = e.peer;
    }
    this.parent.delete(u);
    for (let i = 0; i < chain.length; i++) {
      const { child, edge } = chain[i];
      this.parent.set(edge.peer, {
        peer: child,
        xModN: edge.xModN,
        factors: edge.factors,
        lps: edge.lps,
      });
    }
  }

  addPartial(u: bigint, v: bigint, xModN: bigint, factors: Int32Array, lps: bigint[]): SmoothRelation | null {
    if (u === v) {
      // p^2 directly in single relation! (e.g. 2LP where lp1 === lp2)
      const odd: number[] = [];
      for (let i = 0; i < factors.length; i += 2) {
        if ((factors[i + 1] & 1) === 1) odd.push(factors[i]);
      }
      return {
        xModN,
        factors,
        oddIndices: new Int32Array(odd),
        extraSqrtModN: u % this.N,
      };
    }

    const ru = this.getRoot(u);
    const rv = this.getRoot(v);

    if (ru === rv) {
      // Cycle detected! Extract LCA path between u and v
      const pu = this.pathToRoot(u, 8);
      const pv = this.pathToRoot(v, 8);
      if (!pu || !pv) return null; // keep cycles short for sparse linear algebra

      const visitedU = new Map<bigint, number>();
      visitedU.set(u, 0);
      for (let i = 0; i < pu.length; i++) {
        visitedU.set(pu[i].edge.peer, i + 1);
      }

      let lca = v;
      let lenV = 0;
      if (!visitedU.has(v)) {
        for (let j = 0; j < pv.length; j++) {
          const cand = pv[j].edge.peer;
          if (visitedU.has(cand)) {
            lca = cand;
            lenV = j + 1;
            break;
          }
        }
      }
      const lenU = visitedU.get(lca) ?? 0;
      if (lenU + lenV + 1 > 6) return null; // cap cycle length <= 6 edges

      let combX = xModN;
      let combFactors = factors;
      const lpCounts = new Map<bigint, number>();
      for (const lp of lps) lpCounts.set(lp, (lpCounts.get(lp) ?? 0) + 1);

      for (let i = 0; i < lenU; i++) {
        const e = pu[i].edge;
        combX = (combX * e.xModN) % this.N;
        combFactors = mergeFactors(combFactors, e.factors).factors;
        for (const lp of e.lps) lpCounts.set(lp, (lpCounts.get(lp) ?? 0) + 1);
      }
      for (let j = 0; j < lenV; j++) {
        const e = pv[j].edge;
        combX = (combX * e.xModN) % this.N;
        combFactors = mergeFactors(combFactors, e.factors).factors;
        for (const lp of e.lps) lpCounts.set(lp, (lpCounts.get(lp) ?? 0) + 1);
      }

      let extraSqrt = 1n;
      for (const [lp, cnt] of lpCounts.entries()) {
        if ((cnt & 1) !== 0) return null; // safety invariant: every LP in cycle has even multiplicity
        const half = cnt >> 1;
        for (let h = 0; h < half; h++) {
          extraSqrt = (extraSqrt * (lp % this.N)) % this.N;
        }
      }

      const odd: number[] = [];
      for (let i = 0; i < combFactors.length; i += 2) {
        if ((combFactors[i + 1] & 1) === 1) odd.push(combFactors[i]);
      }

      return {
        xModN: combX,
        factors: combFactors,
        oddIndices: new Int32Array(odd),
        extraSqrtModN: extraSqrt,
      };
    }

    // Merge smaller tree into larger tree
    const su = this.compSize.get(ru) ?? 1;
    const sv = this.compSize.get(rv) ?? 1;
    if (su <= sv) {
      this.rerootAt(u);
      this.parent.set(u, { peer: v, xModN, factors, lps });
      this.compSize.set(rv, su + sv);
    } else {
      this.rerootAt(v);
      this.parent.set(v, { peer: u, xModN, factors, lps });
      this.compSize.set(ru, su + sv);
    }
    return null;
  }
}

/** Singleton Removal Purge to compress sparse GF(2) matrix before linear algebra */
function purgeSingletons(relations: SmoothRelation[], numCols: number): {
  activeRelIndices: Int32Array;
  remappedRows: Int32Array[];
  activeCols: number;
} {
  const nRels = relations.length;
  const alive = new Uint8Array(nRels);
  alive.fill(1);
  const colCounts = new Int32Array(numCols);

  for (let r = 0; r < nRels; r++) {
    const odds = relations[r].oddIndices;
    for (let j = 0; j < odds.length; j++) colCounts[odds[j]]++;
  }

  // Iteratively drop relations containing a column of weight 1 ONLY when excess permits
  let aliveCount = nRels;
  let changed = true;
  let passes = 0;
  while (changed && passes < 8 && aliveCount > 64) {
    changed = false;
    passes++;
    let activeColsEst = 0;
    for (let c = 0; c < numCols; c++) if (colCounts[c] > 0) activeColsEst++;
    if (aliveCount <= activeColsEst + 12) break;

    for (let r = 0; r < nRels; r++) {
      if (!alive[r]) continue;
      const odds = relations[r].oddIndices;
      let hasSingleton = false;
      for (let j = 0; j < odds.length; j++) {
        if (colCounts[odds[j]] === 1) {
          hasSingleton = true;
          break;
        }
      }
      if (hasSingleton && aliveCount > activeColsEst + 8) {
        alive[r] = 0;
        aliveCount--;
        changed = true;
        for (let j = 0; j < odds.length; j++) {
          const c = odds[j];
          colCounts[c]--;
          if (colCounts[c] === 0) activeColsEst--;
        }
      }
    }
  }

  const colMap = new Int32Array(numCols);
  colMap.fill(-1);
  let activeCols = 0;
  for (let c = 0; c < numCols; c++) {
    if (colCounts[c] > 0) colMap[c] = activeCols++;
  }

  const activeList: number[] = [];
  const remappedRows: Int32Array[] = [];
  for (let r = 0; r < nRels; r++) {
    if (!alive[r]) continue;
    activeList.push(r);
    const odds = relations[r].oddIndices;
    const mapped = new Int32Array(odds.length);
    for (let j = 0; j < odds.length; j++) mapped[j] = colMap[odds[j]];
    remappedRows.push(mapped);
  }

  return {
    activeRelIndices: new Int32Array(activeList),
    remappedRows,
    activeCols,
  };
}

/** 64-bit Word-Packed GF(2) Gaussian Elimination (`BigUint64Array`) -> returns nullspace subsets of row indices */
function solveNullspaceGauss64(rows: Int32Array[], numCols: number, maxDeps = 24): number[][] {
  const m = rows.length;
  const colWords = Math.max(1, (numCols + 63) >>> 6);
  const histWords = Math.max(1, (m + 63) >>> 6);

  const mat = new BigUint64Array(m * colWords);
  const hist = new BigUint64Array(m * histWords);

  for (let r = 0; r < m; r++) {
    const rOff = r * colWords;
    const odds = rows[r];
    for (let j = 0; j < odds.length; j++) {
      const c = odds[j];
      if (c >= 0) {
        mat[rOff + (c >>> 6)] |= 1n << BigInt(c & 63);
      }
    }
    hist[r * histWords + (r >>> 6)] |= 1n << BigInt(r & 63);
  }

  const isPivotRow = new Uint8Array(m);
  for (let col = 0; col < numCols; col++) {
    const wIdx = col >>> 6;
    const mask = 1n << BigInt(col & 63);
    let pivot = -1;
    for (let r = 0; r < m; r++) {
      if (!isPivotRow[r] && (mat[r * colWords + wIdx] & mask) !== 0n) {
        pivot = r;
        break;
      }
    }
    if (pivot === -1) continue;
    isPivotRow[pivot] = 1;

    const pMatOff = pivot * colWords;
    const pHistOff = pivot * histWords;

    for (let r = 0; r < m; r++) {
      if (r !== pivot && (mat[r * colWords + wIdx] & mask) !== 0n) {
        const rMatOff = r * colWords;
        for (let w = wIdx; w < colWords; w++) {
          mat[rMatOff + w] ^= mat[pMatOff + w];
        }
        const rHistOff = r * histWords;
        for (let hw = 0; hw < histWords; hw++) {
          hist[rHistOff + hw] ^= hist[pHistOff + hw];
        }
      }
    }
  }

  const dependencies: number[][] = [];
  for (let r = 0; r < m && dependencies.length < maxDeps; r++) {
    if (isPivotRow[r]) continue;
    const rMatOff = r * colWords;
    let zero = true;
    for (let w = 0; w < colWords; w++) {
      if (mat[rMatOff + w] !== 0n) {
        zero = false;
        break;
      }
    }
    if (!zero) continue;

    const subset: number[] = [];
    const rHistOff = r * histWords;
    for (let hw = 0; hw < histWords; hw++) {
      let word = hist[rHistOff + hw];
      const baseIdx = hw << 6;
      while (word !== 0n) {
        const lsb = word & -word;
        const bit = Number(bigIntBitLength(lsb)) - 1;
        subset.push(baseIdx + bit);
        word ^= lsb;
      }
    }
    if (subset.length > 0) dependencies.push(subset);
  }
  return dependencies;
}

/**
 * Montgomery 64-bit Parallel Block Lanczos over GF(2) for Large Sparse Matrices (cols > 2200).
 * Solves B^T x = 0 (where B is m x numCols sparse matrix) by running 64-bit block Lanczos on A = B * B^T (m x m symmetric)
 * or M = B^T * B, with seamless fallback to Gauss64 if isotropic block termination needs extra vectors.
 */
function solveNullspaceBlockLanczos64(rows: Int32Array[], numCols: number, maxDeps = 24): number[][] {
  const m = rows.length;
  if (m === 0) return [];

  // Build transpose column -> row lists for O(nnz) sparse matvec
  const colCounts = new Int32Array(numCols);
  let nnz = 0;
  for (let r = 0; r < m; r++) {
    const odds = rows[r];
    nnz += odds.length;
    for (let j = 0; j < odds.length; j++) {
      if (odds[j] >= 0) colCounts[odds[j]]++;
    }
  }
  const colOffsets = new Int32Array(numCols + 1);
  for (let c = 0; c < numCols; c++) colOffsets[c + 1] = colOffsets[c] + colCounts[c];
  const colRows = new Int32Array(nnz);
  const cursor = new Int32Array(colOffsets.subarray(0, numCols));
  for (let r = 0; r < m; r++) {
    const odds = rows[r];
    for (let j = 0; j < odds.length; j++) {
      const c = odds[j];
      if (c >= 0) colRows[cursor[c]++] = r;
    }
  }

  const MASK64 = 0xffffffffffffffffn;
  let rng = 0x9e3779b97f4a7c15n;
  const nextRand64 = (): bigint => {
    rng ^= (rng << 13n) & MASK64;
    rng ^= rng >> 7n;
    rng ^= (rng << 17n) & MASK64;
    return rng & MASK64;
  };

  // Multiply B^T (numCols x m): u[c] = XOR_{r in col c} x[r]
  const mulBT = (x: BigUint64Array, outCols: BigUint64Array): void => {
    for (let c = 0; c < numCols; c++) {
      let acc = 0n;
      const end = colOffsets[c + 1];
      for (let k = colOffsets[c]; k < end; k++) {
        acc ^= x[colRows[k]];
      }
      outCols[c] = acc;
    }
  };

  // Multiply B (m x numCols): y[r] = XOR_{c in row r} u[c]
  const mulB = (u: BigUint64Array, outRows: BigUint64Array): void => {
    for (let r = 0; r < m; r++) {
      let acc = 0n;
      const odds = rows[r];
      for (let j = 0; j < odds.length; j++) {
        const c = odds[j];
        if (c >= 0) acc ^= u[c];
      }
      outRows[r] = acc;
    }
  };

  // Inner product U^T * V over 64-bit blocks: returns 64-entry BigUint64Array (64x64 bit matrix)
  const blockDot = (U: BigUint64Array, V: BigUint64Array, len: number): BigUint64Array => {
    const res = new BigUint64Array(64);
    for (let i = 0; i < len; i++) {
      let u = U[i];
      const v = V[i];
      if (u === 0n || v === 0n) continue;
      while (u !== 0n) {
        const lsb = u & -u;
        const bit = bigIntBitLength(lsb) - 1;
        res[bit] ^= v;
        u ^= lsb;
      }
    }
    return res;
  };

  // Multiply n-row block U by 64x64 bit matrix M64: out[i] ^= U[i] * M64
  const mulBlock64 = (U: BigUint64Array, M64: BigUint64Array, out: BigUint64Array, len: number): void => {
    for (let i = 0; i < len; i++) {
      let u = U[i];
      if (u === 0n) continue;
      let acc = 0n;
      while (u !== 0n) {
        const lsb = u & -u;
        const bit = bigIntBitLength(lsb) - 1;
        acc ^= M64[bit];
        u ^= lsb;
      }
      out[i] ^= acc;
    }
  };

  // Montgomery Winv selection on symmetric 64x64 matrix T = V^T A V
  const computeWinv = (T: BigUint64Array, maskS: bigint): { winv: BigUint64Array; newMaskS: bigint; rank: number } => {
    const M = new BigUint64Array(64);
    const inv = new BigUint64Array(64);
    for (let i = 0; i < 64; i++) {
      M[i] = T[i];
      inv[i] = 1n << BigInt(i);
    }
    let outMask = 0n;
    let rank = 0;

    // Prefer columns allowed in maskS first, then remaining columns
    const order: number[] = [];
    for (let c = 0; c < 64; c++) if (((maskS >> BigInt(c)) & 1n) !== 0n) order.push(c);
    for (let c = 0; c < 64; c++) if (((maskS >> BigInt(c)) & 1n) === 0n) order.push(c);

    for (const col of order) {
      const bitMask = 1n << BigInt(col);
      let pivot = -1;
      if ((M[col] & bitMask) !== 0n) {
        pivot = col;
      } else {
        for (const r of order) {
          if (((outMask >> BigInt(r)) & 1n) === 0n && (M[r] & bitMask) !== 0n) {
            pivot = r;
            break;
          }
        }
      }
      if (pivot === -1) continue;
      if (pivot !== col) {
        const tmpM = M[col];
        M[col] = M[pivot];
        M[pivot] = tmpM;
        const tmpI = inv[col];
        inv[col] = inv[pivot];
        inv[pivot] = tmpI;
      }
      outMask |= bitMask;
      rank++;
      for (let r = 0; r < 64; r++) {
        if (r !== col && (M[r] & bitMask) !== 0n) {
          M[r] ^= M[col];
          inv[r] ^= inv[col];
        }
      }
    }

    const winv = new BigUint64Array(64);
    for (let c = 0; c < 64; c++) {
      if (((outMask >> BigInt(c)) & 1n) !== 0n) {
        winv[c] = inv[c] & outMask;
      }
    }
    return { winv, newMaskS: outMask, rank };
  };

  // Solve A x = A y where A = B * B^T (m x m), then B^T (x ^ y) lies in small subspace; finish via 128-vec Gauss!
  const y = new BigUint64Array(m);
  for (let i = 0; i < m; i++) y[i] = nextRand64();

  const tmpCols = new BigUint64Array(numCols);
  const v0 = new BigUint64Array(m);
  mulBT(y, tmpCols);
  mulB(tmpCols, v0); // v0 = A * y

  let vCurr = new BigUint64Array(v0);
  let vPrev = new BigUint64Array(m);
  let xSol = new BigUint64Array(m);
  const av = new BigUint64Array(m);
  const nextV = new BigUint64Array(m);

  let winvPrev = new BigUint64Array(64);
  let vtAvPrev = new BigUint64Array(64);
  let maskPrev = MASK64;

  const maxIter = Math.ceil(numCols / 52) + 24;
  for (let iter = 0; iter < maxIter; iter++) {
    mulBT(vCurr, tmpCols);
    mulB(tmpCols, av); // av = A * vCurr = B * (B^T * vCurr)

    const vtAv = blockDot(vCurr, av, m);
    let allZero = true;
    for (let b = 0; b < 64; b++) {
      if (vtAv[b] !== 0n) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const { winv, newMaskS, rank } = computeWinv(vtAv, maskPrev);
    if (rank === 0) break;

    // xSol ^= vCurr * winv * (vCurr^T * v0)
    const vtV0 = blockDot(vCurr, v0, m);
    const coeffX = new BigUint64Array(64);
    for (let i = 0; i < 64; i++) {
      let row = winv[i];
      let acc = 0n;
      while (row !== 0n) {
        const lsb = row & -row;
        const bit = bigIntBitLength(lsb) - 1;
        acc ^= vtV0[bit];
        row ^= lsb;
      }
      coeffX[i] = acc;
    }
    mulBlock64(vCurr, coeffX, xSol, m);

    // Compute next orthogonal block nextV
    // Start with A * vCurr * newMaskS + vCurr * (~newMaskS)
    const notS = (~newMaskS) & MASK64;
    for (let i = 0; i < m; i++) {
      nextV[i] = (av[i] & newMaskS) ^ (vCurr[i] & notS);
    }

    // D = winv * (av^T * av * S + vtAv) -> simplified orthogonalization against vCurr and vPrev:
    const vtNext = blockDot(vCurr, nextV, m);
    const c1 = new BigUint64Array(64);
    for (let i = 0; i < 64; i++) {
      let row = winv[i];
      let acc = 0n;
      while (row !== 0n) {
        const lsb = row & -row;
        const bit = bigIntBitLength(lsb) - 1;
        acc ^= vtNext[bit];
        row ^= lsb;
      }
      c1[i] = acc;
    }
    mulBlock64(vCurr, c1, nextV, m);

    if (iter > 0) {
      const vPrevNext = blockDot(vPrev, av, m);
      const c2 = new BigUint64Array(64);
      for (let i = 0; i < 64; i++) {
        let row = winvPrev[i];
        let acc = 0n;
        while (row !== 0n) {
          const lsb = row & -row;
          const bit = bigIntBitLength(lsb) - 1;
          acc ^= vPrevNext[bit] & newMaskS;
          row ^= lsb;
        }
        c2[i] = acc;
      }
      mulBlock64(vPrev, c2, nextV, m);
    }

    vPrev.set(vCurr);
    vCurr.set(nextV);
    winvPrev = winv;
    vtAvPrev = vtAv;
    maskPrev = newMaskS;
    void vtAvPrev;
  }

  // Combine candidate block Z = [xSol ^ y, vCurr] (128 vectors in R^m) and extract exact nullspace of B^T Z = 0!
  const cand1 = new BigUint64Array(m);
  for (let i = 0; i < m; i++) cand1[i] = xSol[i] ^ y[i];
  const btCand1 = new BigUint64Array(numCols);
  const btVCurr = new BigUint64Array(numCols);
  mulBT(cand1, btCand1);
  mulBT(vCurr, btVCurr);

  // Build 128 x numCols miniature problem: find combinations of the 128 column vectors whose image under B^T is 0!
  const miniRows: Int32Array[] = [];
  for (let b = 0; b < 64; b++) {
    const mask = 1n << BigInt(b);
    const nz: number[] = [];
    for (let c = 0; c < numCols; c++) {
      if ((btCand1[c] & mask) !== 0n) nz.push(c);
    }
    miniRows.push(new Int32Array(nz));
  }
  for (let b = 0; b < 64; b++) {
    const mask = 1n << BigInt(b);
    const nz: number[] = [];
    for (let c = 0; c < numCols; c++) {
      if ((btVCurr[c] & mask) !== 0n) nz.push(c);
    }
    miniRows.push(new Int32Array(nz));
  }

  const miniDeps = solveNullspaceGauss64(miniRows, numCols, maxDeps);
  const fullDeps: number[][] = [];

  for (const comb of miniDeps) {
    let mask1 = 0n;
    let mask2 = 0n;
    for (const idx of comb) {
      if (idx < 64) mask1 |= 1n << BigInt(idx);
      else mask2 |= 1n << BigInt(idx - 64);
    }
    const rowSubset: number[] = [];
    for (let r = 0; r < m; r++) {
      // Parity of popcount((cand1[r] & mask1) ^ (vCurr[r] & mask2))
      let v = (cand1[r] & mask1) ^ (vCurr[r] & mask2);
      let parity = 0;
      while (v !== 0n) {
        parity ^= 1;
        v &= v - 1n;
      }
      if (parity === 1) rowSubset.push(r);
    }
    if (rowSubset.length > 0) fullDeps.push(rowSubset);
  }

  if (fullDeps.length > 0) return fullDeps;
  return solveNullspaceGauss64(rows, numCols, maxDeps);
}

/**
 * Main SIQS / HGS Factorization Engine
 */
export function runSiqsFactorization(N: bigint, options: SiqsOptions = {}): SiqsResult {
  const t0 = performance.now();
  const wasm = createWasmFactorizationContext();

  if (N < 4n) {
    return {
      factor: 1n,
      elapsedMs: 0,
      multiplierK: 1,
      fbSize: 0,
      polynomialsTried: 0,
      fullRelations: 0,
      cyclesMerged: 0,
      squfofSplits: 0,
      matrixSolver: 'DirectSquare',
      wasmSimd: wasm.simdSupported,
    };
  }
  if ((N & 1n) === 0n) {
    return {
      factor: 2n,
      elapsedMs: performance.now() - t0,
      multiplierK: 1,
      fbSize: 1,
      polynomialsTried: 0,
      fullRelations: 0,
      cyclesMerged: 0,
      squfofSplits: 0,
      matrixSolver: 'DirectSquare',
      wasmSimd: wasm.simdSupported,
    };
  }

  const rootN = isqrtFast(N);
  if (rootN * rootN === N) {
    return {
      factor: rootN,
      elapsedMs: performance.now() - t0,
      multiplierK: 1,
      fbSize: 1,
      polynomialsTried: 0,
      fullRelations: 0,
      cyclesMerged: 0,
      squfofSplits: 0,
      matrixSolver: 'DirectSquare',
      wasmSimd: wasm.simdSupported,
    };
  }

  const k = selectKnuthSchroeppelMultiplier(N);
  if (k > 1) {
    const gk = gcdFast(BigInt(k), N);
    if (gk > 1n && gk < N) {
      return {
        factor: gk,
        elapsedMs: performance.now() - t0,
        multiplierK: k,
        fbSize: 1,
        polynomialsTried: 0,
        fullRelations: 0,
        cyclesMerged: 0,
        squfofSplits: 0,
        matrixSolver: 'DirectSquare',
        wasmSimd: wasm.simdSupported,
      };
    }
  }

  const kN = BigInt(k) * N;
  const bits = bigIntBitLength(kN);
  const params = getSiqsParams(bits);

  // Build Factor Base: index 0 = sign (-1), index 1 = prime 2, indices 2..fbLen-1 = odd primes with (kN | p) = 1
  const fbPrimes: number[] = [1, 2]; // slot 0 represents sign bit
  const fbSqrtKN: number[] = [0, Number(kN & 1n)];
  const fbLogs: number[] = [0, 1];

  for (let i = 0; i < ODD_PRIMES.length && fbPrimes.length < params.fbTarget; i++) {
    const p = ODD_PRIMES[i];
    const rem = Number(kN % BigInt(p));
    if (rem === 0) {
      const g = gcdFast(BigInt(p), N);
      if (g > 1n && g < N) {
        return {
          factor: g,
          elapsedMs: performance.now() - t0,
          multiplierK: k,
          fbSize: fbPrimes.length,
          polynomialsTried: 0,
          fullRelations: 0,
          cyclesMerged: 0,
          squfofSplits: 0,
          matrixSolver: 'DirectSquare',
          wasmSimd: wasm.simdSupported,
        };
      }
      continue;
    }
    if (legendreNum(rem, p) === 1) {
      fbPrimes.push(p);
      fbSqrtKN.push(tonelliShanksNum(rem, p));
      fbLogs.push(Math.max(1, Math.round(Math.log2(p))));
    }
  }

  const fbLen = fbPrimes.length;
  const BLOCK_SIZE = 32768;
  const halfM = params.halfBlocks * BLOCK_SIZE;
  const totalSpan = 2 * halfM;
  const numBlocks = 2 * params.halfBlocks;

  // Populate Wasm linear memory factor-base prime & log arrays once
  const fbPrimesBig: bigint[] = new Array(fbLen);
  for (let i = 0; i < fbLen; i++) {
    wasm.primes[i] = fbPrimes[i];
    wasm.logs[i] = fbLogs[i];
    fbPrimesBig[i] = BigInt(fbPrimes[i]);
  }
  const pArr = wasm.primes;

  const maxFbPrime = BigInt(fbPrimes[fbLen - 1]);
  const lpBound = maxFbPrime * BigInt(params.lpMultiplier);
  const lpBound2 = params.enable2LP ? maxFbPrime * maxFbPrime * 6400n : lpBound;
  const lpBound2Bits = bigIntBitLength(lpBound2);
  const aExpsBuf = new Int32Array(12);

  const targetA = isqrtFast(2n * kN) / BigInt(halfM);
  const targetLogA = Math.max(4, Math.log(Number(targetA > 0n ? (targetA > (1n << 52n) ? (1n << 52n) : targetA) : 10n)));

  // Choose number of prime factors `s` in A so q_j falls comfortably inside FB
  const midIdx = Math.min(fbLen - 4, Math.max(8, Math.floor(fbLen * 0.35)));
  const avgLogP = Math.log(fbPrimes[midIdx] || 31);
  const sCount = Math.max(2, Math.min(9, Math.round(bigIntBitLength(targetA > 1n ? targetA : 8n) * Math.LN2 / avgLogP)));
  void targetLogA;

  // Target log2(|g(x)|) = log2(M * sqrt(kN / 2)) - slackBits
  const approxGxBits = Math.max(12, Math.floor(bits * 0.5 + Math.log2(halfM) - 0.5) - params.slackBits);
  const sieveThreshold = Math.max(8, Math.min(245, approxGxBits));

  const neededRelations = fbLen + 28;
  const relations: SmoothRelation[] = [];
  const cycleGraph = new LargePrimeCycleGraph(N);

  let polynomialsTried = 0;
  let partial1LP = 0;
  let partial2LP = 0;
  let cyclesMerged = 0;
  let squfofSplits = 0;

  // Optional A1 LUT for fast non-destructive candidate A tie-breaking
  const a1Lut = options.useA1Ranking !== false && bits >= 100 ? getA1EnergyLut() : null;

  // Preallocate working buffers
  const baseSol1 = new Int32Array(fbLen);
  const baseSol2 = new Int32Array(fbLen);
  const bAinvFlat = new Int32Array((sCount + 1) * fbLen);
  const isAPrime = new Uint8Array(fbLen);

  // Pool of FB indices from which to draw `sCount` primes for A
  const poolMin = Math.max(3, Math.min(fbLen - sCount - 2, Math.floor(fbLen * 0.12)));
  const poolMax = Math.max(poolMin + sCount + 1, Math.min(fbLen - 1, Math.floor(fbLen * 0.75)));
  const poolSpan = Math.max(1, poolMax - poolMin);

  let aGroupAttempt = 0;
  const maxTimeMs = options.maxTimeMs ?? 120000;

  while (relations.length < neededRelations) {
    if (options.shouldAbort?.() || performance.now() - t0 > maxTimeMs) break;

    // Pick best candidate A out of 3 deterministic draws (using closeness to targetA + A1 subspace tie-break)
    let bestIndices: number[] = [];
    let bestAScore = -Infinity;

    for (let candIdx = 0; candIdx < 3; candIdx++) {
      aGroupAttempt++;
      const chosen: number[] = [];
      let seed = (aGroupAttempt * 2654435761 + candIdx * 40503) >>> 0;
      let prodLog2 = 0;
      const goalLog2 = Math.max(6, bigIntBitLength(targetA > 1n ? targetA : 64n));

      for (let t = 0; t < sCount - 1; t++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        let idx = poolMin + (seed % poolSpan);
        while (chosen.includes(idx)) {
          idx = poolMin + ((idx - poolMin + 1) % poolSpan);
        }
        chosen.push(idx);
        prodLog2 += Math.log2(fbPrimes[idx]);
      }

      // Pick last prime closest to remaining log2 budget
      const remLog2 = Math.max(3, goalLog2 - prodLog2);
      const wantP = Math.pow(2, Math.min(18, remLog2));
      let bestLast = poolMin;
      let bestDiff = Infinity;
      for (let idx = Math.max(3, poolMin - 10); idx < fbLen; idx++) {
        if (chosen.includes(idx)) continue;
        const d = Math.abs(fbPrimes[idx] - wantP);
        if (d < bestDiff) {
          bestDiff = d;
          bestLast = idx;
        }
      }
      chosen.push(bestLast);
      chosen.sort((a, b) => a - b);

      let score = -Math.abs(prodLog2 + Math.log2(fbPrimes[bestLast]) - goalLog2);
      if (a1Lut) {
        let aLow = 1;
        for (const id of chosen) aLow = Math.imul(aLow, fbPrimes[id]) & 0x7ffff;
        score += a1Lut[aLow] * 0.25;
      }
      if (score > bestAScore) {
        bestAScore = score;
        bestIndices = chosen;
      }
    }

    isAPrime.fill(0);
    let A = 1n;
    for (let j = 0; j < sCount; j++) {
      const idx = bestIndices[j];
      isAPrime[idx] = 1;
      A *= BigInt(fbPrimes[idx]);
    }

    // Compute B_j terms (j = 0 .. sCount - 1)
    const bTerms: bigint[] = new Array(sCount);
    let B = 0n;
    for (let j = 0; j < sCount; j++) {
      const idx = bestIndices[j];
      const q = fbPrimes[idx];
      const qBig = BigInt(q);
      const Aj = A / qBig;
      const ajModQ = Number(Aj % qBig);
      const inv = modInvNum(ajModQ, q);
      let gamma = Math.floor((fbSqrtKN[idx] * inv) % q);
      if (gamma > q >>> 1) gamma = q - gamma;
      const Bj = Aj * BigInt(gamma);
      bTerms[j] = Bj;
      B += Bj;
    }

    // Precompute initial roots baseSol1, baseSol2 (at polyIdx = 0) and B_ainv[j][i]
    for (let i = 1; i < fbLen; i++) {
      if (isAPrime[i]) {
        baseSol1[i] = -1;
        baseSol2[i] = -1;
        continue;
      }
      const p = fbPrimes[i];
      const pBig = BigInt(p);
      const aModP = Number(A % pBig);
      const ainv = modInvNum(aModP, p);
      const bModP = Number(((B % pBig) + pBig) % pBig);
      const sq = fbSqrtKN[i];

      const r1 = (Math.floor((((sq - bModP + p) % p) * ainv) % p) + (halfM % p)) % p;
      const r2 = (Math.floor((((p - sq - bModP + p) % p) * ainv) % p) + (halfM % p)) % p;
      baseSol1[i] = r1;
      baseSol2[i] = r1 === r2 ? -1 : r2;

      for (let j = 1; j < sCount; j++) {
        const bjModP = Number(bTerms[j] % pBig);
        bAinvFlat[j * fbLen + i] = Math.floor((((2 * bjModP) % p) * ainv) % p);
      }
    }

    const numPolys = 1 << (sCount - 1);
    let prevGray = 0;

    for (let polyIdx = 0; polyIdx < numPolys && relations.length < neededRelations; polyIdx++) {
      if (polyIdx > 0) {
        const gray = polyIdx ^ (polyIdx >>> 1);
        const diff = prevGray ^ gray;
        const bit = 31 - Math.clz32(diff); // 0 .. sCount - 2
        const j = bit + 1;
        const becameMinus = (gray & diff) !== 0;
        prevGray = gray;

        const rowOff = j * fbLen;
        if (becameMinus) {
          B -= 2n * bTerms[j];
          for (let i = 1; i < fbLen; i++) {
            const s1Old = baseSol1[i];
            if (s1Old < 0) continue;
            const p = pArr[i];
            const delta = bAinvFlat[rowOff + i];
            let s1 = s1Old + delta;
            if (s1 >= p) s1 -= p;
            baseSol1[i] = s1;
            const s2Old = baseSol2[i];
            if (s2Old >= 0) {
              let s2 = s2Old + delta;
              if (s2 >= p) s2 -= p;
              baseSol2[i] = s2;
            }
          }
        } else {
          B += 2n * bTerms[j];
          for (let i = 1; i < fbLen; i++) {
            const s1Old = baseSol1[i];
            if (s1Old < 0) continue;
            const p = pArr[i];
            const delta = bAinvFlat[rowOff + i];
            let s1 = s1Old - delta;
            if (s1 < 0) s1 += p;
            baseSol1[i] = s1;
            const s2Old = baseSol2[i];
            if (s2Old >= 0) {
              let s2 = s2Old - delta;
              if (s2 < 0) s2 += p;
              baseSol2[i] = s2;
            }
          }
        }
      }

      polynomialsTried++;
      const C = (B * B - kN) / A;
      const twoB = B << 1n;

      // Copy polynomial starting roots into Wasm r1/r2 arrays for block 0
      wasm.r1.set(baseSol1.subarray(0, fbLen), 0);
      wasm.r2.set(baseSol2.subarray(0, fbLen), 0);
      const startPrimeIdx = Math.min(params.sieveSkipIdx, fbLen);
      const earlyCheckIdx = Math.min(fbLen, 192);
      const logsArr = wasm.logs;

      for (let blk = 0; blk < numBlocks && relations.length < neededRelations; blk++) {
        const hitCount = wasm.sieveBlock(BLOCK_SIZE, startPrimeIdx, fbLen, sieveThreshold);
        const blkBase = blk * BLOCK_SIZE;

        for (let h = 0; h < hitCount; h++) {
          const hitOffset = wasm.hits[h];
          const sievePos = blkBase + hitOffset;
          if (sievePos >= totalSpan) continue;
          const x = BigInt(sievePos - halfM);
          const ax = A * x;
          const gx = x * (ax + twoB) + C;
          if (gx === 0n) {
            const g0 = gcdFast(ax + B, N);
            if (g0 > 1n && g0 < N) {
              return {
                factor: g0,
                elapsedMs: performance.now() - t0,
                multiplierK: k,
                fbSize: fbLen,
                polynomialsTried,
                fullRelations: relations.length,
                cyclesMerged,
                squfofSplits,
                matrixSolver: 'DirectSquare',
                wasmSimd: wasm.simdSupported,
              };
            }
            continue;
          }

          let rem = gx < 0n ? -gx : gx;
          const facPairs: number[] = [];

          // Sign column (index 0) + factors from A (since (Ax+B)^2 - kN = A * g(x))
          if (gx < 0n) facPairs.push(0, 1);

          // Divide out prime 2 (index 1) via bit shifts
          let exp2 = 0;
          while ((rem & 1n) === 0n) {
            rem >>= 1n;
            exp2++;
          }
          if (exp2 > 0) facPairs.push(1, exp2);

          // Pre-divide by A's sCount primes so rem reflects true non-A cofactor
          for (let j = 0; j < sCount; j++) {
            const idxA = bestIndices[j];
            const pBig = fbPrimesBig[idxA];
            let exp = 0;
            while (rem % pBig === 0n) {
              rem /= pBig;
              exp++;
            }
            aExpsBuf[j] = exp + 1;
          }

          // Stage 0: tiny skipped primes (2 .. startPrimeIdx - 1)
          let aPtr = 0;
          for (let i = 2; i < startPrimeIdx; i++) {
            if (aPtr < sCount && bestIndices[aPtr] === i) {
              facPairs.push(i, aExpsBuf[aPtr++]);
              continue;
            }
            const p = pArr[i];
            const posModP = sievePos % p;
            if (posModP === baseSol1[i] || posModP === baseSol2[i]) {
              const pBig = fbPrimesBig[i];
              let exp = 0;
              while (rem % pBig === 0n) {
                rem /= pBig;
                exp++;
              }
              if (exp > 0) facPairs.push(i, exp);
            }
          }

          // Stage 1 Early-Exit Filter (before small primes):
          let remSieveLog = wasm.sieveBuf[hitOffset];
          if (bigIntBitLength(rem) > lpBound2Bits + remSieveLog + 10) {
            continue;
          }

          // Check dense small primes (startPrimeIdx .. earlyCheckIdx - 1) and track remaining sieve log budget
          for (let i = startPrimeIdx; i < earlyCheckIdx; i++) {
            if (aPtr < sCount && bestIndices[aPtr] === i) {
              facPairs.push(i, aExpsBuf[aPtr++]);
              continue;
            }
            const p = pArr[i];
            const s1 = baseSol1[i];
            const posModP = sievePos % p;
            if (posModP === s1 || posModP === baseSol2[i]) {
              remSieveLog -= logsArr[i];
              const pBig = fbPrimesBig[i];
              let exp = 0;
              while (rem % pBig === 0n) {
                rem /= pBig;
                exp++;
              }
              if (exp > 0) facPairs.push(i, exp);
            }
          }

          // Stage 2 Tight Early-Exit Filter (before scanning thousands of large FB primes >= p_192!):
          if (rem > lpBound2 && bigIntBitLength(rem) > lpBound2Bits + Math.max(0, remSieveLog) + 5) {
            continue;
          }

          // Scan remaining large FB primes (earlyCheckIdx .. fbLen - 1), stopping early once rem === 1n
          for (let i = earlyCheckIdx; i < fbLen; i++) {
            if (aPtr < sCount && bestIndices[aPtr] === i) {
              facPairs.push(i, aExpsBuf[aPtr++]);
              continue;
            }
            if (rem === 1n) {
              while (aPtr < sCount) {
                facPairs.push(bestIndices[aPtr], aExpsBuf[aPtr]);
                aPtr++;
              }
              break;
            }

            const p = pArr[i];
            const s1 = baseSol1[i];
            const posModP = sievePos % p;
            if (posModP === s1 || posModP === baseSol2[i]) {
              const pBig = fbPrimesBig[i];
              let exp = 0;
              while (rem % pBig === 0n) {
                rem /= pBig;
                exp++;
              }
              if (exp > 0) facPairs.push(i, exp);
            }
          }

          if (rem > lpBound2) continue;

          const xModN = (((ax + B) % N) + N) % N;

          if (rem === 1n) {
            const odd: number[] = [];
            for (let f = 0; f < facPairs.length; f += 2) {
              if ((facPairs[f + 1] & 1) === 1) odd.push(facPairs[f]);
            }
            relations.push({
              xModN,
              factors: new Int32Array(facPairs),
              oddIndices: new Int32Array(odd),
              extraSqrtModN: 1n,
            });
          } else if (rem <= lpBound) {
            // Single Large Prime (1LP): edge (0 <-> rem)
            partial1LP++;
            const merged = cycleGraph.addPartial(0n, rem, xModN, new Int32Array(facPairs), [rem]);
            if (merged) {
              cyclesMerged++;
              relations.push(merged);
            }
          } else if (params.enable2LP && rem <= lpBound2 && rem < (1n << 64n) - (1n << 33n)) {
            // Double Large Prime (2LP): skip if rem is prime, else split instantly via Wasm i64 SQUFOF64!
            if (!isProbablePrime64(rem)) {
              const lp1 = wasm.squfof64(rem, 12000);
              if (lp1 > 1n && lp1 < rem) {
                const lp2 = rem / lp1;
                if (lp1 <= lpBound && lp2 <= lpBound && isProbablePrime64(lp1) && isProbablePrime64(lp2)) {
                  squfofSplits++;
                  partial2LP++;
                  const merged = cycleGraph.addPartial(lp1, lp2, xModN, new Int32Array(facPairs), [lp1, lp2]);
                  if (merged) {
                    cyclesMerged++;
                    relations.push(merged);
                  }
                }
              }
            }
          }
        }
      }

      if (options.onProgress && (polynomialsTried & 7) === 0) {
        const dtSec = Math.max(0.001, (performance.now() - t0) / 1000);
        options.onProgress({
          bits,
          multiplierK: k,
          fbSize: fbLen,
          sieveM: halfM,
          polynomialsTried,
          fullRelations: relations.length,
          partial1LP,
          partial2LP,
          cyclesMerged,
          squfofSplits,
          neededRelations,
          relationsPerSec: Math.round(relations.length / dtSec),
          wasmSimd: wasm.simdSupported,
        });
      }
    }

    // Attempt GF(2) solve as soon as we have surplus relations; if unlucky trivial gcd, gather 24 more relations!
    if (relations.length >= neededRelations) {
      const { activeRelIndices, remappedRows, activeCols } = purgeSingletons(relations, fbLen);
      const useLanczos = activeCols > 2200;
      const solverLabel: 'BitPacked-Gauss64' | 'BlockLanczos64' = useLanczos
        ? 'BlockLanczos64'
        : 'BitPacked-Gauss64';

      const deps = useLanczos
        ? solveNullspaceBlockLanczos64(remappedRows, activeCols, 32)
        : solveNullspaceGauss64(remappedRows, activeCols, 32);

      for (const dep of deps) {
        let prodX = 1n;
        let extraY = 1n;
        const totalExps = new Int32Array(fbLen);

        for (let idx = 0; idx < dep.length; idx++) {
          const rel = relations[activeRelIndices[dep[idx]]];
          prodX = (prodX * rel.xModN) % N;
          extraY = (extraY * rel.extraSqrtModN) % N;
          const facs = rel.factors;
          for (let f = 0; f < facs.length; f += 2) {
            totalExps[facs[f]] += facs[f + 1];
          }
        }

        let prodY = extraY;
        for (let i = 1; i < fbLen; i++) {
          const halfExp = totalExps[i] >>> 1;
          if (halfExp > 0) {
            prodY = (prodY * modPowBig(BigInt(fbPrimes[i]), BigInt(halfExp), N)) % N;
          }
        }

        const diff = prodX >= prodY ? prodX - prodY : prodY - prodX;
        const g1 = gcdFast(diff, N);
        if (g1 > 1n && g1 < N) {
          return {
            factor: g1,
            elapsedMs: performance.now() - t0,
            multiplierK: k,
            fbSize: fbLen,
            polynomialsTried,
            fullRelations: relations.length,
            cyclesMerged,
            squfofSplits,
            matrixSolver: solverLabel,
            wasmSimd: wasm.simdSupported,
          };
        }
        const g2 = gcdFast((prodX + prodY) % N, N);
        if (g2 > 1n && g2 < N) {
          return {
            factor: g2,
            elapsedMs: performance.now() - t0,
            multiplierK: k,
            fbSize: fbLen,
            polynomialsTried,
            fullRelations: relations.length,
            cyclesMerged,
            squfofSplits,
            matrixSolver: solverLabel,
            wasmSimd: wasm.simdSupported,
          };
        }
      }
      // Need a few more independent relations
      if (relations.length >= fbLen + 120) break;
    }
  }

  return {
    factor: 1n,
    elapsedMs: performance.now() - t0,
    multiplierK: k,
    fbSize: fbLen,
    polynomialsTried,
    fullRelations: relations.length,
    cyclesMerged,
    squfofSplits,
    matrixSolver: 'BitPacked-Gauss64',
    wasmSimd: wasm.simdSupported,
  };
}
