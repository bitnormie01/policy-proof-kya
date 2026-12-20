import { describe, expect, it, vi } from 'vitest';
import { StepError, withReadRetry } from '../src/retry.js';

describe('read-only retry', () => {
  it('backs off and returns once a read succeeds', async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const result = withReadRetry('rpc-balance', async () => {
        if (++calls < 3) throw new Error('transient');
        return 'done';
      });
      expect(calls).toBe(1);
      await vi.advanceTimersByTimeAsync(999);
      expect(calls).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(calls).toBe(2);
      await vi.advanceTimersByTimeAsync(2000);
      await expect(result).resolves.toBe('done');
      expect(calls).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('names the exhausted read without exposing the underlying response', async () => {
    vi.useFakeTimers();
    try {
      const result = withReadRetry('rpc-receipt', async () => {
        throw new Error('raw remote detail');
      });
      const assertion = expect(result).rejects.toMatchObject({
        name: 'StepError', step: 'rpc-receipt', message: 'rpc-receipt: read failed after 3 attempts',
      } satisfies Partial<StepError>);
      await vi.advanceTimersByTimeAsync(3000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });
});
