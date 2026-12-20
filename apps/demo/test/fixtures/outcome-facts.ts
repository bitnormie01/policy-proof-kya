import { StrKey } from '@stellar/stellar-sdk';
import { PAYMENT_STROOPS, TESTNET_PASSPHRASE, XLM_SAC } from '../../src/config.js';
import type { PaymentWindow, RefusalTrace, SessionFacts } from '../../src/outcomes.js';
import type { PayerObservation } from '../../src/payer.js';
import type { SettlementFacts } from '../../src/settlement.js';

// Public-data fixtures only: no authenticators, signing keys, authorization entries, or real broadcasts.
const bytes = (n: number) => new Uint8Array(32).fill(n);
const g = (n: number) => StrKey.encodeEd25519PublicKey(bytes(n));
const c = (n: number) => StrKey.encodeContract(bytes(n));
const hash = (n: number) => n.toString(16).padStart(64, '0');
export type OutcomeFixture = { s: SessionFacts; a: Extract<PayerObservation, { status: 200 }>; b: Extract<PayerObservation, { status: 403 }>; w: PaymentWindow; f: SettlementFacts; t: RefusalTrace };
export function outcomeFixture(): OutcomeFixture {
  const cap = { account: c(1), agent: g(2), ruleId: 7, deployTx: hash(1), adminTx: hash(2), adminLedger: 800, limitStroops: 50000000n, periodLedgers: 17280 };
  // Independent wallets can legitimately use the same local rule ID. Distinguish them by account and run.
  const above = { account: c(3), agent: g(4), ruleId: 7, deployTx: hash(3), adminTx: hash(4), adminLedger: 801, limitStroops: 60000000n, periodLedgers: 17280 };
  const s: SessionFacts = { runId: '1'.repeat(32), proposalSha256: hash(10), payTo: g(5), facilitator: g(6),
    issuedAtMs: 10000, expiresAtMs: 200000, capped: cap, aboveCeiling: above };
  const a: Extract<PayerObservation, { status: 200 }> = { status: 200, account: cap.account,
    signedRuleId: 7, item: 'agent-report', reportedTx: hash(5) };
  const b: Extract<PayerObservation, { status: 403 }> = { status: 403, account: above.account,
    signedRuleId: 7, failedRuleId: 7, error: '403: unbounded agent', reason: 'unbounded_agent', reportedTx: null };
  const w: PaymentWindow = { beforeLedger: 802, afterLedger: 804, nowMs: 44000 };
  const invocation = { from: cap.account, to: s.payTo, asset: XLM_SAC, amount: PAYMENT_STROOPS };
  const f: SettlementFacts = { passphrase: TESTNET_PASSPHRASE, hash: a.reportedTx, ledger: 803,
    latestLedger: 805, closeTimeSec: 41, feeSource: s.facilitator, feeBid: 21000n, feeCharged: 15000n,
    agent: cap.agent, ruleId: 7, invocation, event: { ...invocation } };
  const t: RefusalTrace = { runId: s.runId, account: above.account, settleBefore: 1, settleAfter: 1 };
  return { s, a, b, w, f, t };
}
