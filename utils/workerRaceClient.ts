import { computeA1Signature24D } from './a1SubspaceEngine';
import {
  AcceleratorMode,
  factorizeMasterSync,
  isProbablePrime,
  MasterFactorizationReport,
} from './factorizationSolvers';
import { SiqsProgress } from './siqsEngine';
import type { WorkerRequestMessage, WorkerResponseMessage } from './factorizationWorker';

let nextRequestId = 1;

function spawnFactorWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  try {
    return new Worker(new URL('./factorizationWorker.ts', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
}

function runSingleWorkerTask(
  nStr: string,
  mode: AcceleratorMode,
  includeA1Signature: boolean,
  onProgress?: (p: SiqsProgress) => void,
  signal?: AbortSignal
): Promise<{ report: MasterFactorizationReport; terminate: () => void }> {
  return new Promise((resolve, reject) => {
    const worker = spawnFactorWorker();
    if (!worker) {
      try {
        const rep = factorizeMasterSync(nStr, mode, { includeA1Signature, onProgress });
        resolve({ report: rep, terminate: () => {} });
      } catch (err) {
        reject(err);
      }
      return;
    }

    const id = nextRequestId++;
    let settled = false;

    const cleanup = () => {
      try {
        worker.terminate();
      } catch {
        // ignore
      }
    };

    if (signal) {
      if (signal.aborted) {
        cleanup();
        reject(new Error('Factorization aborted'));
        return;
      }
      signal.addEventListener(
        'abort',
        () => {
          if (!settled) {
            settled = true;
            cleanup();
            reject(new Error('Factorization aborted'));
          }
        },
        { once: true }
      );
    }

    worker.onmessage = (ev: MessageEvent<WorkerResponseMessage>) => {
      const msg = ev.data;
      if (!msg || msg.id !== id) return;
      if (msg.type === 'progress') {
        onProgress?.(msg.progress);
      } else if (msg.type === 'done') {
        if (!settled) {
          settled = true;
          cleanup();
          resolve({ report: msg.report, terminate: cleanup });
        }
      } else if (msg.type === 'error') {
        if (!settled) {
          settled = true;
          cleanup();
          reject(new Error(msg.error));
        }
      }
    };

    worker.onerror = (err) => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error(err.message || 'Worker execution failed'));
      }
    };

    const req: WorkerRequestMessage = { id, n: nStr, mode, includeA1Signature };
    worker.postMessage(req);
  });
}

/**
 * Multi-Core Non-Blocking Factorization Orchestrator:
 * - Instant synchronous execution (< 2ms) for <= 20-digit composites & all primes
 * - Parallel Dual-Core Web Worker Race (SIQS/HGS Wasm-SIMD vs Montgomery A1-QMC ECM) for >= 28-digit composites
 * - Live streaming SIQS telemetry (`relations/sec`, `FB`, `cycles`, `SQUFOF64`)
 */
export async function factorizeMasterAsync(
  nInput: string | bigint,
  mode: AcceleratorMode = 'AUTO_RACE',
  options?: {
    onProgress?: (p: SiqsProgress) => void;
    includeA1Signature?: boolean;
    signal?: AbortSignal;
  }
): Promise<MasterFactorizationReport> {
  const t0 = performance.now();
  const cleanStr = typeof nInput === 'string' ? nInput.trim().replace(/[,_\s]/g, '') : nInput.toString();
  if (!/^\d+$/.test(cleanStr)) {
    throw new Error('المدخل يجب أن يكون عدداً صحيحاً موجباً صالحاً.');
  }
  const N = BigInt(cleanStr);
  if (N < 2n) {
    throw new Error('العدد N يجب أن يكون أكبر من أو يساوي 2.');
  }

  const includeA1 = options?.includeA1Signature ?? true;

  // Fast sub-millisecond path: <= 20 digits OR probable prime
  if (cleanStr.length <= 20 || isProbablePrime(N)) {
    return factorizeMasterSync(N, mode, {
      onProgress: options?.onProgress,
      includeA1Signature: includeA1,
    });
  }

  // Fallback to sync when Web Workers are unavailable (e.g. Node CLI)
  if (typeof Worker === 'undefined') {
    return factorizeMasterSync(N, mode, {
      onProgress: options?.onProgress,
      includeA1Signature: includeA1,
    });
  }

  // Single-worker execution for explicit engine modes or medium 21..27-digit composites
  if (mode !== 'AUTO_RACE' || cleanStr.length < 28) {
    const { report } = await runSingleWorkerTask(
      cleanStr,
      mode,
      includeA1,
      options?.onProgress,
      options?.signal
    );
    return report;
  }

  // >= 28 digits in AUTO_RACE: True Multi-Core Parallel Race!
  // Core 1 runs Wasm-SIMD SIQS/HGS while Core 2 runs Montgomery A1-QMC ECM simultaneously!
  const raceAbort = new AbortController();
  if (options?.signal) {
    options.signal.addEventListener('abort', () => raceAbort.abort(), { once: true });
  }

  const siqsPromise = runSingleWorkerTask(
    cleanStr,
    'SIQS_ONLY',
    false,
    options?.onProgress,
    raceAbort.signal
  );
  const ecmPromise = runSingleWorkerTask(
    cleanStr,
    'ECM_ONLY',
    false,
    undefined,
    raceAbort.signal
  );

  return new Promise<MasterFactorizationReport>((resolve, reject) => {
    let pending = 2;
    let settled = false;
    let fallbackReport: MasterFactorizationReport | null = null;

    const handleFinish = (label: string, rep: MasterFactorizationReport) => {
      if (settled) return;
      if (rep.nontrivialSplit !== null) {
        settled = true;
        raceAbort.abort();
        const totalElapsed = Number((performance.now() - t0).toFixed(4));
        resolve({
          ...rep,
          mode: 'AUTO_RACE',
          winningEngine: `Multi-Core Race [${label}] -> ${rep.winningEngine}`,
          elapsedMs: totalElapsed,
          a1Signature: includeA1 ? computeA1Signature24D(N) : undefined,
        });
        return;
      }

      fallbackReport = rep;
      pending--;
      if (pending === 0 && !settled) {
        settled = true;
        resolve({
          ...fallbackReport,
          mode: 'AUTO_RACE',
          elapsedMs: Number((performance.now() - t0).toFixed(4)),
          a1Signature: includeA1 ? computeA1Signature24D(N) : undefined,
        });
      }
    };

    siqsPromise
      .then(({ report }) => handleFinish('Core-1 SIQS', report))
      .catch((err) => {
        pending--;
        if (pending === 0 && !settled) {
          settled = true;
          if (fallbackReport) resolve(fallbackReport);
          else reject(err);
        }
      });

    ecmPromise
      .then(({ report }) => handleFinish('Core-2 ECM', report))
      .catch((err) => {
        pending--;
        if (pending === 0 && !settled) {
          settled = true;
          if (fallbackReport) resolve(fallbackReport);
          else reject(err);
        }
      });
  });
}
