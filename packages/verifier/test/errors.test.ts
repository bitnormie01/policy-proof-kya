import { describe, expect, it } from 'vitest';
import { PaymentDecodeError, VerifierUnavailableError } from '../src/errors';

describe('errors', () => {
  it('names each error class and keeps the message', () => {
    const a = new PaymentDecodeError('not base64');
    const b = new VerifierUnavailableError('timeout');
    expect(a).toBeInstanceOf(Error);
    expect(a.name).toBe('PaymentDecodeError');
    expect(a.message).toBe('not base64');
    expect(b).toBeInstanceOf(Error);
    expect(b.name).toBe('VerifierUnavailableError');
    expect(b.message).toBe('timeout');
  });
});
