import { Networks } from '@stellar/stellar-sdk';
import { Client } from 'smart-account-kit-bindings';
import { SmartAccountKit, createCallContractContext, createSpendingLimitParams } from 'smart-account-kit';
import type { SmartAccountConfig } from 'smart-account-kit';
import { DAILY_CEILING_STROOPS, DAILY_ABOVE_CEILING_STROOPS, LIMIT_PERIOD_LEDGERS, TESTNET_PASSPHRASE,
  TESTNET_RPC_URL, XLM_SAC } from '../src/config.js';
import { PREVIEW_ORIGIN } from './review.js';

// Review-only descriptors. Deliberately NOT a SmartAccountConfig: the constructor must never receive a partial profile.
export const REVIEW_NETWORK = Object.freeze({ rpcUrl: TESTNET_RPC_URL, networkPassphrase: TESTNET_PASSPHRASE,
  rpId: 'localhost', indexerUrl: false, horizonUrl: false } as const satisfies
  Pick<SmartAccountConfig, 'rpcUrl' | 'networkPassphrase' | 'rpId' | 'indexerUrl' | 'horizonUrl'>);
export const REVIEW_CREATE = Object.freeze({ autoSubmit: true, autoFund: false, forceMethod: 'rpc',
  authenticatorSelection: Object.freeze({ authenticatorAttachment: 'platform', residentKey: 'required' } as const)
} as const satisfies NonNullable<Parameters<SmartAccountKit['createWallet']>[2]>);
export const REVIEW_ADMIN = Object.freeze({ forceMethod: 'rpc' } as const satisfies
  NonNullable<Parameters<SmartAccountKit['signAndSubmitAdmin']>[1]>);

// No kit construction, account, rule installation, live handle, credential, URL input, or permission.
export function sdkImportSummary(): string {
  if (typeof Client !== 'function' || typeof SmartAccountKit.prototype.createWallet !== 'function' ||
      typeof SmartAccountKit.prototype.signAndSubmitAdmin !== 'function' || typeof SmartAccountKit.prototype.convertPolicyParams !== 'function' ||
      Networks.TESTNET !== REVIEW_NETWORK.networkPassphrase || PREVIEW_ORIGIN !== 'http://localhost:49173') {
    throw new Error('Unsupported SDK profile');
  }
  const scope = createCallContractContext(XLM_SAC);
  if (scope.tag !== 'CallContract' || scope.values[0] !== XLM_SAC) throw new Error('Unexpected rule scope');
  const a = createSpendingLimitParams(DAILY_CEILING_STROOPS, LIMIT_PERIOD_LEDGERS);
  const b = createSpendingLimitParams(DAILY_ABOVE_CEILING_STROOPS, LIMIT_PERIOD_LEDGERS);
  return 'Offline SDK profile | Testnet only | A: ' + a.spending_limit + ' stroops / ' + a.period_ledgers +
    ' ledgers | B: ' + b.spending_limit + ' stroops / ' + b.period_ledgers +
    ' ledgers | No setup, approval or payment.';
}
