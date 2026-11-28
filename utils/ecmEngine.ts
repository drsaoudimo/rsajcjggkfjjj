/**
 * High-Speed Montgomery-Curve Elliptic Curve Method (ECM Stage 1 + Stage 2)
 * - Suyama parameterization (guaranteed group torsion Z/12Z or Z/2Z x Z/6Z over F_p)
 * - 6D Quasi-Monte Carlo curve seeding via orthonormalized A1 subspace
 * - Inversion-free projective Montgomery differential ladder (xDBL + xADD)
 * - Periodic Stage-1 early-exit GCD + Stage-2 Wheel-210 Baby-Step / Giant-Step continuation
 */

import { getA1QmcSuyamaSigma } from './a1SubspaceEngine';
import { gcdFast, bigIntBitLength } from './zf12LehmanEngine';

export interface EcmResult {
  factor: bigint;
  curvesTried: number;
  stageFound: 0 | 1 | 2;
  b1Used: number;
  b2Used: number;
  elapsedMs: number;
}

export interface EcmOptions {
  maxCurves?: number;
  startCurveIndex?: number;
  customSchedule?: Array<{ b1: number; b2: number; curves: number }>;
  shouldAbort?: () => boolean;
}

interface ProjPoint {
  x: bigint;
  z: bigint;
}

// Sieve primes up to 200,000 once at module load (< 2 ms)
const MAX_SIEVE_PRIME = 200000;
const PRIMES: Int32Array = (() => {
  const isComp = new Uint8Array(MAX_SIEVE_PRIME + 1);
  const out: number[] = [2];
  for (let i = 3; i <= MAX_SIEVE_PRIME; i += 2) {
    if (!isComp[i]) {
      out.push(i);
      if (i * i <= MAX_SIEVE_PRIME) {
        for (let j = i * i; j <= MAX_SIEVE_PRIME; j += 2 * i) isComp[j] = 1;
      }
    }
  }
  return new Int32Array(out);
})();

const IS_PRIME_FLAGS: Uint8Array = (() => {
  const flags = new Uint8Array(MAX_SIEVE_PRIME + 1);
  for (let i = 0; i < PRIMES.length; i++) flags[PRIMES[i]] = 1;
  return flags;
})();

// Coprime residues in [1 .. 104] mod 210 (24 baby steps for Wheel-210 Stage 2)
const WHEEL210_HALF_SPOKES: readonly number[] = (() => {
  const arr: number[] = [];
  for (let j = 1; j < 105; j += 2) {
    if (j % 3 !== 0 && j % 5 !== 0 && j % 7 !== 0) arr.push(j);
  }
  return arr;
})();

function modPos(a: bigint, n: bigint): bigint {
  const r = a % n;
  return r < 0n ? r + n : r;
}

/** Extended GCD: returns { g, inv } where a * inv ≡ g (mod n) */
function extGcdMod(a: bigint, n: bigint): { g: bigint; inv: bigint } {
  let oldR = modPos(a, n);
  let r = n;
  let oldS = 1n;
  let s = 0n;
  while (r !== 0n) {
    const q = oldR / r;
    const tmpR = oldR - q * r;
    oldR = r;
    r = tmpR;
    const tmpS = oldS - q * s;
    oldS = s;
    s = tmpS;
  }
  return { g: oldR, inv: oldS < 0n ? oldS + n : oldS };
}

function xDBL(P: ProjPoint, a24: bigint, n: bigint): ProjPoint {
  const sum = (P.x + P.z) % n;
  const diff = modPos(P.x - P.z, n);
  const u = (sum * sum) % n;
  const v = (diff * diff) % n;
  const fourXZ = modPos(u - v, n);
  const x2 = (u * v) % n;
  const z2 = (fourXZ * ((v + a24 * fourXZ) % n)) % n;
  return { x: x2, z: z2 };
}

function xADD(P: ProjPoint, Q: ProjPoint, diffPQ: ProjPoint, n: bigint): ProjPoint {
  const u = (modPos(P.x - P.z, n) * ((Q.x + Q.z) % n)) % n;
  const v = (((P.x + P.z) % n) * modPos(Q.x - Q.z, n)) % n;
  const add = (u + v) % n;
  const sub = modPos(u - v, n);
  return {
    x: (diffPQ.z * ((add * add) % n)) % n,
    z: (diffPQ.x * ((sub * sub) % n)) % n,
  };
}

function montgomeryLadder(P: ProjPoint, k: number, a24: bigint, n: bigint): ProjPoint {
  if (k === 1) return P;
  if (k === 2) return xDBL(P, a24, n);

  let R0: ProjPoint = P;
  let R1: ProjPoint = xDBL(P, a24, n);
  const topBit = 30 - Math.clz32(k); // second highest bit down to 0
  for (let b = topBit; b >= 0; b--) {
    if (((k >> b) & 1) === 0) {
      R1 = xADD(R0, R1, P, n);
      R0 = xDBL(R0, a24, n);
    } else {
      R0 = xADD(R0, R1, P, n);
      R1 = xDBL(R1, a24, n);
    }
  }
  return R0;
}

function defaultEcmSchedule(bits: number): Array<{ b1: number; b2: number; curves: number }> {
  if (bits <= 64) {
    return [
      { b1: 250, b2: 5000, curves: 8 },
      { b1: 1000, b2: 25000, curves: 16 },
    ];
  }
  if (bits <= 110) {
    return [
      { b1: 500, b2: 12000, curves: 10 },
      { b1: 2000, b2: 60000, curves: 25 },
      { b1: 11000, b2: 180000, curves: 40 },
    ];
  }
  if (bits <= 165) {
    return [
      { b1: 1000, b2: 30000, curves: 12 },
      { b1: 5000, b2: 120000, curves: 35 },
      { b1: 25000, b2: 200000, curves: 80 },
    ];
  }
  return [
    { b1: 2000, b2: 60000, curves: 20 },
    { b1: 11000, b2: 200000, curves: 60 },
    { b1: 50000, b2: 200000, curves: 160 },
  ];
}

/**
 * Runs Montgomery-Curve ECM with Suyama QMC seeding (Stage 1 + Stage 2).
 */
export function runEcmFactorization(N: bigint, options: EcmOptions = {}): EcmResult {
  const t0 = performance.now();
  if (N < 4n) {
    return { factor: 1n, curvesTried: 0, stageFound: 0, b1Used: 0, b2Used: 0, elapsedMs: 0 };
  }
  if ((N & 1n) === 0n) {
    return { factor: 2n, curvesTried: 0, stageFound: 0, b1Used: 0, b2Used: 0, elapsedMs: performance.now() - t0 };
  }

  const bits = bigIntBitLength(N);
  const schedule = options.customSchedule ?? defaultEcmSchedule(bits);
  const maxCurvesCap = options.maxCurves ?? 300;
  let curveIdx = options.startCurveIndex ?? 0;
  let curvesTried = 0;

  for (const tier of schedule) {
    const b1 = tier.b1;
    const b2 = Math.min(tier.b2, MAX_SIEVE_PRIME);

    for (let c = 0; c < tier.curves && curvesTried < maxCurvesCap; c++) {
      if (options.shouldAbort?.()) {
        return {
          factor: 1n,
          curvesTried,
          stageFound: 0,
          b1Used: b1,
          b2Used: b2,
          elapsedMs: performance.now() - t0,
        };
      }

      curvesTried++;
      const sigma = getA1QmcSuyamaSigma(curveIdx++);
      const u = modPos(sigma * sigma - 5n, N);
      const v = modPos(4n * sigma, N);
      const vMinusU = modPos(v - u, N);

      const u3 = (((u * u) % N) * u) % N;
      const v3 = (((v * v) % N) * v) % N;
      const denom = (16n * ((u3 * v) % N)) % N;

      const { g: gInv, inv: denomInv } = extGcdMod(denom, N);
      if (gInv > 1n && gInv < N) {
        return {
          factor: gInv,
          curvesTried,
          stageFound: 0,
          b1Used: b1,
          b2Used: b2,
          elapsedMs: performance.now() - t0,
        };
      }
      if (gInv === N) continue;

      const vmu3 = (((vMinusU * vMinusU) % N) * vMinusU) % N;
      const num = (vmu3 * ((3n * u + v) % N)) % N;
      const a24 = (num * denomInv) % N;

      let Q: ProjPoint = { x: u3, z: v3 };

      // --- Stage 1: Multiply Q by all prime powers p^e <= B1 ---
      let pIdx = 0;
      let batchCheck = 0;
      while (pIdx < PRIMES.length) {
        const p = PRIMES[pIdx];
        if (p > b1) break;
        let pe = p;
        const lim = Math.floor(b1 / p);
        while (pe <= lim) pe *= p;
        Q = montgomeryLadder(Q, pe, a24, N);

        batchCheck++;
        if (batchCheck === 64) {
          batchCheck = 0;
          const g1 = gcdFast(Q.z, N);
          if (g1 > 1n && g1 < N) {
            return {
              factor: g1,
              curvesTried,
              stageFound: 1,
              b1Used: b1,
              b2Used: b2,
              elapsedMs: performance.now() - t0,
            };
          }
          if (g1 === N) break;
        }
        pIdx++;
      }

      const gStage1 = gcdFast(Q.z, N);
      if (gStage1 > 1n && gStage1 < N) {
        return {
          factor: gStage1,
          curvesTried,
          stageFound: 1,
          b1Used: b1,
          b2Used: b2,
          elapsedMs: performance.now() - t0,
        };
      }
      if (gStage1 === N || b2 <= b1) continue;

      // --- Stage 2: Baby-Step / Giant-Step with Wheel D = 210 ---
      // Build j*Q for odd j in [1..103] via differential additions: j*Q = (j-2)*Q + 2*Q
      const twoQ = xDBL(Q, a24, N);
      const oddPts = new Array<ProjPoint>(53); // index k => (2k + 1)*Q for k in 0..51
      oddPts[0] = Q; // 1*Q
      oddPts[1] = xADD(twoQ, Q, Q, N); // 3*Q
      for (let k = 2; k <= 51; k++) {
        oddPts[k] = xADD(oddPts[k - 1], twoQ, oddPts[k - 2], N);
      }

      const S = montgomeryLadder(Q, 210, a24, N); // Giant step = 210 * Q
      const startM = Math.max(1, Math.floor(b1 / 210));
      const endM = Math.ceil(b2 / 210);

      let Gprev = startM > 1 ? montgomeryLadder(S, startM - 1, a24, N) : { x: 0n, z: 0n };
      let Gcurr = montgomeryLadder(S, startM, a24, N);

      let acc = 1n;
      let gSteps = 0;

      for (let m = startM; m <= endM; m++) {
        const center = m * 210;
        for (let sIdx = 0; sIdx < WHEEL210_HALF_SPOKES.length; sIdx++) {
          const j = WHEEL210_HALF_SPOKES[sIdx];
          const pMinus = center - j;
          const pPlus = center + j;
          const hitMinus = pMinus > b1 && pMinus <= b2 && IS_PRIME_FLAGS[pMinus] === 1;
          const hitPlus = pPlus > b1 && pPlus <= b2 && IS_PRIME_FLAGS[pPlus] === 1;
          if (hitMinus || hitPlus) {
            const B = oddPts[(j - 1) >> 1];
            const cross = modPos(Gcurr.x * B.z - Gcurr.z * B.x, N);
            if (cross !== 0n) {
              acc = (acc * cross) % N;
            }
          }
        }

        gSteps++;
        if (gSteps === 32) {
          gSteps = 0;
          const g2 = gcdFast(acc, N);
          if (g2 > 1n && g2 < N) {
            return {
              factor: g2,
              curvesTried,
              stageFound: 2,
              b1Used: b1,
              b2Used: b2,
              elapsedMs: performance.now() - t0,
            };
          }
          if (g2 === N) break;
        }

        if (m < endM) {
          const Gnext = m === 1 ? xDBL(S, a24, N) : xADD(Gcurr, S, Gprev, N);
          Gprev = Gcurr;
          Gcurr = Gnext;
        }
      }

      const gFinal = gcdFast(acc, N);
      if (gFinal > 1n && gFinal < N) {
        return {
          factor: gFinal,
          curvesTried,
          stageFound: 2,
          b1Used: b1,
          b2Used: b2,
          elapsedMs: performance.now() - t0,
        };
      }
    }
  }

  return {
    factor: 1n,
    curvesTried,
    stageFound: 0,
    b1Used: schedule[schedule.length - 1]?.b1 ?? 0,
    b2Used: schedule[schedule.length - 1]?.b2 ?? 0,
    elapsedMs: performance.now() - t0,
  };
}
