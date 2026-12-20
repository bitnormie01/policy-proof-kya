import { RETRY_ATTEMPTS, RETRY_BASE_MS } from './config.js';

export type ReadStep = 'rpc-health' | 'rpc-network' | 'rpc-receipt' | 'rpc-balance';

export class StepError extends Error {
  constructor(readonly step: ReadStep) {
    super(step + ': read failed after ' + RETRY_ATTEMPTS + ' attempts');
    this.name = 'StepError';
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Callers must give each read its own timeout. Never wrap a write or signature.
export async function withReadRetry<T>(step: ReadStep, read: () => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < RETRY_ATTEMPTS; attempt += 1) {
    try {
      return await read();
    } catch {
      if (attempt + 1 < RETRY_ATTEMPTS) await sleep(RETRY_BASE_MS * 2 ** attempt);
    }
  }
  // Raw remote errors may contain payloads; do not retain or log them.
  throw new StepError(step);
}
