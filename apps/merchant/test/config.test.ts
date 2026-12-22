import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAX_TRANSACTION_FEE_STROOPS,
  PRICE_STROOPS,
  loadConfig,
  loadFacilitatorConfig,
} from '../src/config.js';

const PAY_TO = Keypair.random().publicKey();

describe('loadConfig', () => {
  it('uses the defaults', () => {
    expect(loadConfig({ MERCHANT_PAY_TO: PAY_TO })).toEqual({
      port: 4021,
      payTo: PAY_TO,
      facilitatorUrl: 'http://127.0.0.1:4022',
      rpcUrl: undefined,
      ceilingStroops: undefined,
      tabFile: 'demo-output/tabs.json',
      historyFile: 'demo-output/history.json',
    });
    expect(PRICE_STROOPS).toBe('1000000');
  });

  it('reads every variable', () => {
    expect(
      loadConfig({
        MERCHANT_PAY_TO: PAY_TO,
        PORT: '5000',
        X402_FACILITATOR_URL: 'http://localhost:6000',
        STELLAR_RPC_URL: 'http://localhost:8000/rpc',
        MAX_DAILY_LIMIT_STROOPS: '500000000',
      }),
    ).toEqual({
      port: 5000,
      payTo: PAY_TO,
      facilitatorUrl: 'http://localhost:6000',
      rpcUrl: 'http://localhost:8000/rpc',
      ceilingStroops: 500000000n,
      tabFile: 'demo-output/tabs.json',
      historyFile: 'demo-output/history.json',
    });
  });

  it('rejects a missing or invalid pay-to address', () => {
    expect(() => loadConfig({})).toThrow('MERCHANT_PAY_TO must be a Stellar G-address');
    expect(() => loadConfig({ MERCHANT_PAY_TO: 'nope' })).toThrow('MERCHANT_PAY_TO must be a Stellar G-address');
  });

  it('rejects a bad port and a bad ceiling', () => {
    expect(() => loadConfig({ MERCHANT_PAY_TO: PAY_TO, PORT: 'abc' })).toThrow('PORT must be a port number');
    expect(() => loadConfig({ MERCHANT_PAY_TO: PAY_TO, MAX_DAILY_LIMIT_STROOPS: '-1' })).toThrow(
      'MAX_DAILY_LIMIT_STROOPS must be a positive whole number of stroops',
    );
  });
});

const TOKEN = 'a-token-of-enough-length';

describe('loadFacilitatorConfig', () => {
  it('reads the secret and the defaults', () => {
    const secret = Keypair.random().secret();
    expect(loadFacilitatorConfig({ FACILITATOR_SECRET_KEY: secret, FACILITATOR_AUTH_TOKEN: TOKEN })).toEqual({
      port: 4022,
      secretKey: secret,
      authToken: TOKEN,
      rpcUrl: undefined,
      maxTransactionFeeStroops: DEFAULT_MAX_TRANSACTION_FEE_STROOPS,
    });
    expect(DEFAULT_MAX_TRANSACTION_FEE_STROOPS).toBe(2000000);
  });

  it('never puts the secret in an error message', () => {
    const bad = 'SNOTAREALSECRET';
    let message = '';
    try {
      loadFacilitatorConfig({ FACILITATOR_SECRET_KEY: bad });
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    expect(message).toBe('FACILITATOR_SECRET_KEY must be a Stellar secret seed');
    expect(message).not.toContain(bad);
  });

  it('will not start without a token worth guessing at', () => {
    for (const token of [undefined, '', 'short']) {
      expect(() => loadFacilitatorConfig({ FACILITATOR_SECRET_KEY: Keypair.random().secret(), FACILITATOR_AUTH_TOKEN: token }))
        .toThrow('FACILITATOR_AUTH_TOKEN');
    }
  });

  it('rejects a bad fee ceiling', () => {
    expect(() =>
      loadFacilitatorConfig({
        FACILITATOR_SECRET_KEY: Keypair.random().secret(), FACILITATOR_AUTH_TOKEN: TOKEN,
        MAX_TRANSACTION_FEE_STROOPS: '0',
      }),
    ).toThrow('MAX_TRANSACTION_FEE_STROOPS must be a positive whole number');
  });
});
