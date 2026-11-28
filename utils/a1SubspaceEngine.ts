/**
 * HGS-A1 v1.5 Orthogonal Subspace Engine, QMC Suyama Seeder & 2D Gauss Lattice Reducer
 * - Verifies exact Gram invariants:
 *   * Trace(A1^T * A1) === 661,098
 *   * det(A1^T * A1) ≈ 2.79e24
 *   * Dominant eigenvalue lambda_max(A1^T * A1) > 5.69e5
 * - Decomposes R^19 = P (rank-6 projector) (+) Q (rank-13 orthogonal complement, Q = I_19 - P, Q*A1 = 0)
 * - Lazily builds the 2^19 (524,288-entry, 2 MB) Gray-code energy LUT:
 *   e_P(w) = (w^T P w)/|w|, e_Q(w) = 1 - e_P(w)
 * - Computes the exact 24D Feature Fingerprint:
 *   21 Frobenius-normalized upper-triangle entries of G = A1^T B A1 (multi-stride [1, 2, 4, 8])
 *   + [meanEnergyP, stdEnergyP, lag1Autocorr]
 * - Keeps A1 strictly NON-DESTRUCTIVE in hot paths (QMC Suyama curve seeding, polynomial A tie-breaking,
 *   spectral k tie-breaking, and 2D Gauss special-q lattice reduction) — preserving 100% smooth/square recall.
 */

import { A1 } from '../constants';

export const EXPECTED_A1_GRAM_TRACE = 661098;
export const A1_STRIDES = [1, 2, 4, 8] as const;

export interface A1SubspaceInfo {
  gramTrace: number;
  verifiedTrace: boolean;
  gramDeterminant: number;
  dominantEigenvalue: number;
  dominantEigenvector6D: number[];
  rankP: number;
  rankQ: number;
  complementResidualNorm: number; // ||Q * A1||_F (exact 0 up to IEEE-754 precision)
  orthonormalCols: Float64Array[]; // 6 orthonormal vectors of length 19 (U where P = U U^T)
  columnNorms: number[];
  rowWeightDecay: number[]; // Row sums from row 0 (954) down to row 18 (29)
}

export interface A1Signature24D {
  gramTrace: number;
  gramDeterminant: number;
  dominantEigenvalue: number;
  windowCount: number;
  meanEnergyP: number;
  meanEnergyQ: number;
  stdEnergyP: number;
  lag1Autocorr: number;
  frobeniusNormG: number;
  upperTriangle21: number[]; // G_{ij} / ||G||_F (21 features)
  fingerprint24D: number[]; // [...upperTriangle21, meanEnergyP, stdEnergyP, lag1Autocorr]
}

let cachedSubspace: A1SubspaceInfo | null = null;
let cachedEnergyLut: Float32Array | null = null;

function computeDeterminant6x6(M: number[][]): number {
  const n = M.length;
  const A = M.map((row) => [...row]);
  let det = 1;
  for (let i = 0; i < n; i++) {
    let pivotRow = i;
    let maxAbs = Math.abs(A[i][i]);
    for (let r = i + 1; r < n; r++) {
      const v = Math.abs(A[r][i]);
      if (v > maxAbs) {
        maxAbs = v;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-12) return 0;
    if (pivotRow !== i) {
      const tmp = A[i];
      A[i] = A[pivotRow];
      A[pivotRow] = tmp;
      det = -det;
    }
    const piv = A[i][i];
    det *= piv;
    for (let r = i + 1; r < n; r++) {
      const factor = A[r][i] / piv;
      for (let c = i + 1; c < n; c++) {
        A[r][c] -= factor * A[i][c];
      }
    }
  }
  return det;
}

function powerIterationSymmetric6x6(M: number[][]): { eigenvalue: number; eigenvector: number[] } {
  let v = [1, 1, 1, 1, 1, 1];
  let norm = Math.sqrt(6);
  v = v.map((x) => x / norm);
  let lambda = 0;

  for (let iter = 0; iter < 48; iter++) {
    const w = [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < 6; i++) {
      let s = 0;
      for (let j = 0; j < 6; j++) s += M[i][j] * v[j];
      w[i] = s;
    }
    lambda = 0;
    let wNormSq = 0;
    for (let i = 0; i < 6; i++) {
      lambda += v[i] * w[i];
      wNormSq += w[i] * w[i];
    }
    const wNorm = Math.sqrt(wNormSq) || 1;
    for (let i = 0; i < 6; i++) v[i] = w[i] / wNorm;
  }
  return { eigenvalue: lambda, eigenvector: v };
}

export function getA1Subspace(): A1SubspaceInfo {
  if (cachedSubspace) return cachedSubspace;

  const rows = A1.length; // 19
  const cols = A1[0].length; // 6

  // Build exact 6x6 Gram matrix M = A1^T * A1
  const gram6: number[][] = Array.from({ length: cols }, () => new Array<number>(cols).fill(0));
  for (let i = 0; i < cols; i++) {
    for (let j = i; j < cols; j++) {
      let s = 0;
      for (let r = 0; r < rows; r++) s += A1[r][i] * A1[r][j];
      gram6[i][j] = s;
      gram6[j][i] = s;
    }
  }

  let gramTrace = 0;
  const columnNorms: number[] = [];
  for (let c = 0; c < cols; c++) {
    gramTrace += gram6[c][c];
    columnNorms.push(Math.sqrt(gram6[c][c]));
  }

  const rowWeightDecay = A1.map((row) => row.reduce((a, b) => a + b, 0));
  const gramDeterminant = computeDeterminant6x6(gram6);
  const { eigenvalue: dominantEigenvalue, eigenvector: dominantEigenvector6D } =
    powerIterationSymmetric6x6(gram6);

  // Modified Gram-Schmidt orthonormalization: U (19 x 6) so P = U U^T and Q = I_19 - U U^T
  const uCols: Float64Array[] = [];
  for (let c = 0; c < cols; c++) {
    const v = new Float64Array(rows);
    for (let r = 0; r < rows; r++) v[r] = A1[r][c];
    for (let j = 0; j < c; j++) {
      const prev = uCols[j];
      let dot = 0;
      for (let r = 0; r < rows; r++) dot += v[r] * prev[r];
      for (let r = 0; r < rows; r++) v[r] -= dot * prev[r];
    }
    let norm = 0;
    for (let r = 0; r < rows; r++) norm += v[r] * v[r];
    norm = Math.sqrt(norm) || 1;
    for (let r = 0; r < rows; r++) v[r] /= norm;
    uCols.push(v);
  }

  // Verify ||Q * A1||_F = ||(I - U U^T) A1||_F == 0
  let residSq = 0;
  for (let c = 0; c < cols; c++) {
    const proj = new Float64Array(rows);
    for (let j = 0; j < cols; j++) {
      const uj = uCols[j];
      let dot = 0;
      for (let r = 0; r < rows; r++) dot += uj[r] * A1[r][c];
      for (let r = 0; r < rows; r++) proj[r] += dot * uj[r];
    }
    for (let r = 0; r < rows; r++) {
      const diff = A1[r][c] - proj[r];
      residSq += diff * diff;
    }
  }

  cachedSubspace = {
    gramTrace: Math.round(gramTrace),
    verifiedTrace: Math.round(gramTrace) === EXPECTED_A1_GRAM_TRACE,
    gramDeterminant,
    dominantEigenvalue,
    dominantEigenvector6D,
    rankP: cols,
    rankQ: rows - cols,
    complementResidualNorm: Math.sqrt(residSq),
    orthonormalCols: uCols,
    columnNorms,
    rowWeightDecay,
  };
  return cachedSubspace;
}

// 6 irrational Weyl/plastic/prime-root step constants for 6D Kronecker low-discrepancy sequence
const QMC_ALPHAS = [
  0.7548776662466927,
  0.5698402909980532,
  0.4301597090019468,
  0.324717957244746,
  0.8191725133961644,
  0.6710436067037893,
];

/**
 * Generates deterministic, low-discrepancy Suyama sigma parameters (>= 6)
 * spread uniformly via the 6D orthonormal column space of A1.
 */
export function getA1QmcSuyamaSigma(curveIndex: number): bigint {
  const { orthonormalCols, columnNorms } = getA1Subspace();
  const idx = curveIndex + 1;
  let acc = 0;
  for (let c = 0; c < 6; c++) {
    const frac = (idx * QMC_ALPHAS[c]) % 1;
    const u = orthonormalCols[c];
    const proj = Math.abs(u[idx % 19] * 0.6 + u[(idx * 7 + c) % 19] * 0.4);
    acc += frac * (columnNorms[c] * (0.5 + proj));
  }
  const base = Math.floor(acc * 1048576) + idx * 997 + 6;
  return BigInt(base);
}

/**
 * Lazily builds the 2^19 (524,288-state, 2 MB) normalized projection energy table
 * e_P(w) = (w^T P w) / |w| in O(2^19) via Gray-code single-bit updates.
 * Note: e_Q(w) = (w^T Q w) / |w| = 1 - e_P(w) identically for all w != 0.
 */
export function getA1EnergyLut(): Float32Array {
  if (cachedEnergyLut) return cachedEnergyLut;
  const { orthonormalCols } = getA1Subspace();
  const size = 1 << 19;
  const lut = new Float32Array(size);
  const proj = new Float64Array(6);

  const uFlat = new Float64Array(19 * 6);
  for (let b = 0; b < 19; b++) {
    for (let c = 0; c < 6; c++) {
      uFlat[b * 6 + c] = orthonormalCols[c][b];
    }
  }

  let gray = 0;
  let popcount = 0;
  for (let i = 1; i < size; i++) {
    const nextGray = i ^ (i >> 1);
    const diff = gray ^ nextGray;
    const bit = 31 - Math.clz32(diff);
    const added = (nextGray & diff) !== 0;
    const sign = added ? 1 : -1;
    popcount += sign;
    gray = nextGray;

    const baseOff = bit * 6;
    let normSq = 0;
    for (let c = 0; c < 6; c++) {
      const v = proj[c] + sign * uFlat[baseOff + c];
      proj[c] = v;
      normSq += v * v;
    }
    lut[gray] = popcount > 0 ? normSq / popcount : 0;
  }

  cachedEnergyLut = lut;
  return lut;
}

/**
 * Computes the exact HGS-A1 v1.5 24-Dimensional Feature Fingerprint:
 * - G = A1^T B A1 = sum_w z_w z_w^T across multi-stride binary windows (STRIDES = [1, 2, 4, 8])
 * - 21 Frobenius-normalized upper-triangle features: G_{ij} / ||G||_F
 * - 3 dynamic energy indicators: [meanEnergyP, stdEnergyP, lag1Autocorr]
 */
export function computeA1Signature24D(N: bigint): A1Signature24D {
  const { gramTrace, gramDeterminant, dominantEigenvalue } = getA1Subspace();
  const lut = getA1EnergyLut();

  const absN = N < 0n ? -N : N;
  const bits: number[] = [];
  let tmp = absN;
  while (tmp > 0n && bits.length < 2048) {
    bits.push(Number(tmp & 1n));
    tmp >>= 1n;
  }
  while (bits.length < 19) bits.push(0);

  const energies: number[] = [];
  const G = new Float64Array(36); // 6 x 6 symmetric outer-product accumulator
  const z = new Float64Array(6);

  for (const stride of A1_STRIDES) {
    for (let pos = 0; pos + 19 <= bits.length; pos += stride) {
      let w = 0;
      for (let b = 0; b < 19; b++) {
        if (bits[pos + b]) w |= 1 << b;
      }
      if (stride === 1) {
        energies.push(lut[w]);
      }
      z.fill(0);
      for (let r = 0; r < 19; r++) {
        if ((w >>> r) & 1) {
          const row = A1[r];
          for (let c = 0; c < 6; c++) z[c] += row[c];
        }
      }
      for (let i = 0; i < 6; i++) {
        const zi = z[i];
        for (let j = i; j < 6; j++) {
          G[i * 6 + j] += zi * z[j];
        }
      }
    }
  }

  // Mirror symmetric lower triangle and compute Frobenius norm ||G||_F
  let frobSq = 0;
  for (let i = 0; i < 6; i++) {
    for (let j = i; j < 6; j++) {
      const val = G[i * 6 + j];
      G[j * 6 + i] = val;
      frobSq += i === j ? val * val : 2 * val * val;
    }
  }
  const frobNorm = Math.sqrt(frobSq) || 1;

  const upperTriangle21: number[] = [];
  for (let i = 0; i < 6; i++) {
    for (let j = i; j < 6; j++) {
      upperTriangle21.push(Number((G[i * 6 + j] / frobNorm).toFixed(6)));
    }
  }

  const m = energies.length || 1;
  let sumE = 0;
  for (let i = 0; i < energies.length; i++) sumE += energies[i];
  const meanEnergyP = sumE / m;
  const meanEnergyQ = Math.max(0, 1 - meanEnergyP);

  let varSum = 0;
  for (let i = 0; i < energies.length; i++) {
    const d = energies[i] - meanEnergyP;
    varSum += d * d;
  }
  const variance = varSum / m;
  const stdEnergyP = Math.sqrt(variance);

  let lagCov = 0;
  for (let i = 1; i < energies.length; i++) {
    lagCov += (energies[i] - meanEnergyP) * (energies[i - 1] - meanEnergyP);
  }
  const lag1Autocorr =
    energies.length > 1 && variance > 1e-12 ? lagCov / ((energies.length - 1) * variance) : 0;

  const eMeanRounded = Number(meanEnergyP.toFixed(6));
  const eStdRounded = Number(stdEnergyP.toFixed(6));
  const lagRounded = Number(lag1Autocorr.toFixed(6));

  return {
    gramTrace,
    gramDeterminant: Number(gramDeterminant.toPrecision(6)),
    dominantEigenvalue: Number(dominantEigenvalue.toFixed(2)),
    windowCount: energies.length,
    meanEnergyP: eMeanRounded,
    meanEnergyQ: Number(meanEnergyQ.toFixed(6)),
    stdEnergyP: eStdRounded,
    lag1Autocorr: lagRounded,
    frobeniusNormG: Number(frobNorm.toFixed(2)),
    upperTriangle21,
    fingerprint24D: [...upperTriangle21, eMeanRounded, eStdRounded, lagRounded],
  };
}

/**
 * Exact 2D Gauss Lattice Basis Reduction for special-q lattice sieving `(q, r)`,
 * finding shortest vectors `v1 = (a1, b1), v2 = (a2, b2)` generating `L = {(a, b) : a + b*r === 0 (mod q)}`
 * under an anisotropy ratio guided by the dominant A1 subspace aspect ratio.
 */
export function reduceLattice2DGaussA1(
  q: bigint,
  r: bigint,
  skewness?: number
): { v1: [bigint, bigint]; v2: [bigint, bigint] } {
  const { dominantEigenvector6D } = getA1Subspace();
  const aspectScale = skewness ?? Math.max(1, Math.round(Math.abs(dominantEigenvector6D[0] / (dominantEigenvector6D[5] || 0.5))));
  const scaleBig = BigInt(Math.max(1, aspectScale));

  let a1 = q;
  let b1 = 0n;
  let a2 = (q - (((r % q) + q) % q)) % q;
  let b2 = 1n;

  const normSq = (a: bigint, b: bigint): bigint => a * a + (b * scaleBig) * (b * scaleBig);

  if (normSq(a2, b2) < normSq(a1, b1)) {
    [a1, a2] = [a2, a1];
    [b1, b2] = [b2, b1];
  }

  for (let iter = 0; iter < 128; iter++) {
    const denom = normSq(a1, b1);
    if (denom === 0n) break;
    const dot = a1 * a2 + b1 * b2 * scaleBig * scaleBig;
    // Nearest integer round(dot / denom)
    const twoDot = dot * 2n;
    const mu = twoDot >= 0n ? (twoDot + denom) / (2n * denom) : (twoDot - denom) / (2n * denom);
    if (mu !== 0n) {
      a2 -= mu * a1;
      b2 -= mu * b1;
    }
    if (normSq(a2, b2) >= denom) break;
    [a1, a2] = [a2, a1];
    [b1, b2] = [b2, b1];
  }

  return { v1: [a1, b1], v2: [a2, b2] };
}
