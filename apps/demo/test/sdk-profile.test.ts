import { describe, expect, it } from 'vitest';
import { PREVIEW_ORIGIN } from '../browser/review.js';
import { REVIEW_ADMIN, REVIEW_CREATE, REVIEW_NETWORK, sdkImportSummary } from '../browser/sdk-profile.js';
describe('inert SDK profile', () => {
  it('compiles against the actual pinned registration and admin option types with no transport override', () => {
    expect(REVIEW_CREATE).toEqual({autoSubmit:true,autoFund:false,forceMethod:'rpc',
      authenticatorSelection:{authenticatorAttachment:'platform',residentKey:'required'}});
    expect(REVIEW_ADMIN).toEqual({forceMethod:'rpc'});
    expect(Object.isFrozen(REVIEW_CREATE.authenticatorSelection)).toBe(true);
  });
  it('pins Testnet and localhost and has no ready-to-use constructor or relayer config', () => {
    expect(PREVIEW_ORIGIN).toBe('http://localhost:49173');
    expect(REVIEW_NETWORK).toEqual({rpcUrl:'https://soroban-testnet.stellar.org',
      networkPassphrase:'Test SDF Network ; September 2015',rpId:'localhost',indexerUrl:false,horizonUrl:false});
  });
  it('checks actual SDK constructors without calling them and builds only fixed public policy descriptors', () => {
    expect(sdkImportSummary()).toBe('Offline SDK profile | Testnet only | A: 50000000 stroops / 17280 ledgers | B: 60000000 stroops / 17280 ledgers | No setup, approval or payment.');
  });
});
