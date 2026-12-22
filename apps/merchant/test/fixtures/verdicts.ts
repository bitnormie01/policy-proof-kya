import type { DecodedPayment, Evidence, ReasonCode, Verdict } from '@ppkya/verifier';

export const ACCOUNT = 'CC4MVWB4GU2M7HALDMBSIUEY5NDH6POS7AM7FUKPCMYFISTHLM7WJKKR';

export const PAYMENT: DecodedPayment = {
  account: ACCOUNT,
  asset: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
  payTo: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
  amount: '1000000',
  agentKeys: ['ed25519:' + 'ab'.repeat(32)],
  ruleIds: [1],
  nonce: '7',
  expirationLedger: 1000,
};

export const EVIDENCE: Evidence = {
  account: ACCOUNT,
  ledger: 1234,
  wasmHash: 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
  nextId: 2,
  count: 2,
  asset: PAYMENT.asset,
  ceilingStroops: '50000000',
  dailyTotalStroops: '50000000',
  rules: [],
  agentKeys: PAYMENT.agentKeys,
  signedRuleIds: [1],
  failedRuleId: null,
};

export const PASS: Verdict = { ok: true, evidence: EVIDENCE };

export function refusal(reason: ReasonCode, error: string): Verdict {
  return { ok: false, reason, error, detail: 'why', evidence: { ...EVIDENCE, failedRuleId: reason === 'unbounded_agent' ? 1 : null } };
}
