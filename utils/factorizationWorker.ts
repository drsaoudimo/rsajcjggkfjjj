import { AcceleratorMode, factorizeMasterSync, MasterFactorizationReport } from './factorizationSolvers';
import { SiqsProgress } from './siqsEngine';

export interface WorkerRequestMessage {
  id: number;
  n: string;
  mode: AcceleratorMode;
  includeA1Signature?: boolean;
}

export type WorkerResponseMessage =
  | {
      type: 'progress';
      id: number;
      mode: AcceleratorMode;
      progress: SiqsProgress;
    }
  | {
      type: 'done';
      id: number;
      mode: AcceleratorMode;
      report: MasterFactorizationReport;
    }
  | {
      type: 'error';
      id: number;
      mode: AcceleratorMode;
      error: string;
    };

interface WorkerSelfScope {
  onmessage: ((ev: MessageEvent<WorkerRequestMessage>) => void) | null;
  postMessage(message: WorkerResponseMessage): void;
}

const ctx = self as unknown as WorkerSelfScope;

ctx.onmessage = (ev: MessageEvent<WorkerRequestMessage>) => {
  const { id, n, mode, includeA1Signature } = ev.data;
  try {
    const report = factorizeMasterSync(n, mode, {
      includeA1Signature,
      onProgress: (progress) => {
        const msg: WorkerResponseMessage = { type: 'progress', id, mode, progress };
        ctx.postMessage(msg);
      },
    });
    const doneMsg: WorkerResponseMessage = { type: 'done', id, mode, report };
    ctx.postMessage(doneMsg);
  } catch (err: unknown) {
    const errMsg: WorkerResponseMessage = {
      type: 'error',
      id,
      mode,
      error: err instanceof Error ? err.message : String(err),
    };
    ctx.postMessage(errMsg);
  }
};
