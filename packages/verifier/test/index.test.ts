import { describe, expect, it } from 'vitest';
import * as verifier from '../src/index';

describe('public surface', () => {
  it('exports the functions, errors and pins the merchant and demo use', () => {
    expect(typeof verifier.decodePayment).toBe('function');
    expect(typeof verifier.verifyPayer).toBe('function');
    expect(typeof verifier.verifyPayerWith).toBe('function');
    expect(typeof verifier.decide).toBe('function');
    expect(typeof verifier.signerKey).toBe('function');
    expect(new verifier.PaymentDecodeError('x')).toBeInstanceOf(Error);
    expect(new verifier.VerifierUnavailableError('x')).toBeInstanceOf(Error);
    expect(verifier.XLM_SAC).toBe('CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC');
  });
});
