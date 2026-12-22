import { describe, expect, it } from 'vitest';
import { StrKey } from '@stellar/stellar-sdk';
import {
  ACCOUNT_WASM_HASH, SPENDING_LIMIT_POLICY, WEBAUTHN_VERIFIER, ED25519_VERIFIER, XLM_SAC,
  NETWORK, NETWORK_PASSPHRASE, DEFAULT_CEILING_STROOPS, MAX_RULE_IDS, READ_SOURCE_ACCOUNT,
} from '../src/constants';

describe('constants', () => {
  it('pins valid testnet addresses and the v0.8.0 wasm hash', () => {
    for (const id of [SPENDING_LIMIT_POLICY, WEBAUTHN_VERIFIER, ED25519_VERIFIER, XLM_SAC]) {
      expect(StrKey.isValidContract(id)).toBe(true);
    }
    expect(StrKey.isValidEd25519PublicKey(READ_SOURCE_ACCOUNT)).toBe(true);
    expect(ACCOUNT_WASM_HASH).toMatch(/^[0-9a-f]{64}$/);
    expect(NETWORK).toBe('stellar:testnet');
    expect(NETWORK_PASSPHRASE).toBe('Test SDF Network ; September 2015');
    expect(DEFAULT_CEILING_STROOPS).toBe(1000000000n);
    expect(MAX_RULE_IDS).toBe(128);
  });
});
