import { StrKey } from '@stellar/stellar-sdk';
import { DAILY_ABOVE_CEILING_STROOPS, DAILY_CEILING_STROOPS, LIMIT_PERIOD_LEDGERS, NETWORK, PAIR_WINDOW_MS, PAYMENT_STROOPS, TESTNET_PASSPHRASE, XLM_SAC } from './config.js';
import type { PayerObservation } from './payer.js';
import type { SettlementFacts, TransferFacts } from './settlement.js';

export type RoleFacts = Readonly<{ account: string; agent: string; ruleId: number; deployTx: string; adminTx: string; adminLedger: number; limitStroops: bigint; periodLedgers: number }>;
export type SessionFacts = Readonly<{
  runId: string; proposalSha256: string; payTo: string; facilitator: string;
  issuedAtMs: number; expiresAtMs: number; capped: RoleFacts; aboveCeiling: RoleFacts;
}>;
export type PaymentWindow = Readonly<{ beforeLedger: number; afterLedger: number; nowMs: number }>;
export type RefusalTrace = Readonly<{ runId: string; account: string; settleBefore: number; settleAfter: number }>;
export type CheckedPaid = Readonly<{
  runId: string; proposalSha256: string; network: typeof NETWORK; account: string; ruleId: number;
  deployTx: string; adminTx: string; payTo: string; asset: string; amountStroops: string; feeStroops: string;
  feeSource: string; ledger: number; tx: string; status: 200;
}>;
export type CheckedRefusal = Readonly<{
  runId: string; proposalSha256: string; network: typeof NETWORK; account: string; ruleId: number;
  deployTx: string; adminTx: string; status: 403; apiReason: 'unbounded_agent'; tx: null;
}>;
const paid = new WeakMap<CheckedPaid, string>();
const refusal = new WeakMap<CheckedRefusal, string>();
const fail = (): never => { throw new Error('Demo evidence does not match this run'); };

function only(o: object, fields: string): void {
  if (!o || Object.getPrototypeOf(o) !== Object.prototype && Object.getPrototypeOf(o) !== null) return fail();
  const keys = fields.split(' ');
  if (Reflect.ownKeys(o).length !== keys.length || !keys.every((k) => {
    const d = Object.getOwnPropertyDescriptor(o, k);
    return d !== undefined && d.enumerable && 'value' in d;
  })) return fail();
}
const hex = (s: string, size: number) => typeof s === 'string' && s.length === size && /^[a-f0-9]+$/.test(s);
const u32 = (n: number) => Number.isInteger(n) && n >= 0 && n <= 4294967295;
const ledger = (n: number) => u32(n) && n !== 0;
const time = (n: number) => Number.isSafeInteger(n) && n >= 0;
function session(s: SessionFacts): string {
  only(s, 'runId proposalSha256 payTo facilitator issuedAtMs expiresAtMs capped aboveCeiling');
  if (!hex(s.runId, 32) || !hex(s.proposalSha256, 64) || !time(s.issuedAtMs) || !time(s.expiresAtMs) ||
      s.expiresAtMs <= s.issuedAtMs || s.expiresAtMs - s.issuedAtMs > PAIR_WINDOW_MS) return fail();
  const ids: string[] = [];
  for (const r of [s.capped, s.aboveCeiling]) {
    only(r, 'account agent ruleId deployTx adminTx adminLedger limitStroops periodLedgers');
    if (!StrKey.isValidContract(r.account) || r.account === XLM_SAC || !u32(r.ruleId) || !ledger(r.adminLedger) ||
        r.periodLedgers !== LIMIT_PERIOD_LEDGERS || r.limitStroops !== (r === s.capped ? DAILY_CEILING_STROOPS : DAILY_ABOVE_CEILING_STROOPS) ||
        !hex(r.deployTx, 64) || !hex(r.adminTx, 64)) return fail();
    ids.push(r.deployTx, r.adminTx);
  }
  const keys = [s.payTo, s.facilitator, s.capped.agent, s.aboveCeiling.agent];
  if (s.capped.account === s.aboveCeiling.account || new Set(ids).size !== 4 || new Set(keys).size !== 4 ||
      !keys.every(k => StrKey.isValidEd25519PublicKey(k))) return fail();
  // A private binding for the exact two roles and run, including supervised independently checked rule IDs.
  const role = (r: RoleFacts) => [r.account, r.agent, r.ruleId, r.deployTx, r.adminTx, r.adminLedger];
  return JSON.stringify([s.runId, s.proposalSha256, s.payTo, s.facilitator, s.issuedAtMs, s.expiresAtMs,
    role(s.capped), role(s.aboveCeiling)]);
}
function checkTransfer(s: SessionFacts, t: TransferFacts): void {
  only(t, 'asset from to amount');
  if (t.from !== s.capped.account || t.to !== s.payTo || t.asset !== XLM_SAC || t.amount !== PAYMENT_STROOPS) return fail();
}

export function reconcilePaid(s: SessionFacts, o: PayerObservation, w: PaymentWindow, f: SettlementFacts): CheckedPaid {
  const binding = session(s);
  only(o, 'status account signedRuleId item reportedTx');
  only(w, 'beforeLedger afterLedger nowMs');
  only(f, 'passphrase hash ledger latestLedger closeTimeSec feeSource feeBid feeCharged agent ruleId invocation event');
  if (o.status !== 200 || o.account !== s.capped.account || o.signedRuleId !== s.capped.ruleId ||
      o.item !== 'agent-report' || !hex(o.reportedTx, 64) || o.reportedTx !== f.hash ||
      [s.capped.deployTx, s.capped.adminTx, s.aboveCeiling.deployTx, s.aboveCeiling.adminTx].includes(f.hash) ||
      f.passphrase !== TESTNET_PASSPHRASE || f.feeSource !== s.facilitator ||
      f.agent !== s.capped.agent || f.ruleId !== s.capped.ruleId || typeof f.feeBid !== 'bigint' ||
      typeof f.feeCharged !== 'bigint' || f.feeCharged <= 0n || f.feeCharged > f.feeBid || f.feeBid > 2000000n ||
      ![w.beforeLedger, w.afterLedger, f.ledger, f.latestLedger].every(ledger) ||
      w.beforeLedger < Math.max(s.capped.adminLedger, s.aboveCeiling.adminLedger) ||
      f.ledger <= w.beforeLedger || f.ledger > w.afterLedger || f.ledger > f.latestLedger ||
      !time(w.nowMs) || w.nowMs < s.issuedAtMs || w.nowMs >= s.expiresAtMs ||
      !time(f.closeTimeSec * 1000) || f.closeTimeSec * 1000 < s.issuedAtMs || f.closeTimeSec * 1000 > w.nowMs ||
      !Number.isSafeInteger(f.closeTimeSec)) return fail();
  checkTransfer(s, f.invocation);
  checkTransfer(s, f.event);
  const result: CheckedPaid = Object.freeze({ runId: s.runId, proposalSha256: s.proposalSha256, network: NETWORK,
    account: s.capped.account, ruleId: s.capped.ruleId, deployTx: s.capped.deployTx, adminTx: s.capped.adminTx,
    payTo: s.payTo, asset: XLM_SAC, amountStroops: PAYMENT_STROOPS.toString(), feeStroops: f.feeCharged.toString(),
    feeSource: s.facilitator, ledger: f.ledger, tx: f.hash, status: 200 });
  paid.set(result, binding);
  return result;
}

export function reconcileRefused(s: SessionFacts, o: PayerObservation, t: RefusalTrace, nowMs: number): CheckedRefusal {
  const binding = session(s);
  only(o, 'status account signedRuleId error reason failedRuleId reportedTx');
  only(t, 'runId account settleBefore settleAfter');
  if (!time(nowMs) || nowMs < s.issuedAtMs || nowMs >= s.expiresAtMs ||
      o.status !== 403 || o.account !== s.aboveCeiling.account || o.signedRuleId !== s.aboveCeiling.ruleId ||
      o.failedRuleId !== o.signedRuleId || o.error !== '403: unbounded agent' || o.reason !== 'unbounded_agent' ||
      o.reportedTx !== null || t.runId !== s.runId || t.account !== o.account ||
      t.settleBefore !== 1 || t.settleAfter !== 1) return fail();
  const result: CheckedRefusal = Object.freeze({ runId: s.runId, proposalSha256: s.proposalSha256, network: NETWORK,
    account: s.aboveCeiling.account, ruleId: s.aboveCeiling.ruleId, deployTx: s.aboveCeiling.deployTx,
    adminTx: s.aboveCeiling.adminTx, status: 403, apiReason: 'unbounded_agent', tx: null });
  refusal.set(result, binding);
  return result;
}

export function requireCheckedPair(a: CheckedPaid, b: CheckedRefusal): void {
  if (!paid.has(a) || !refusal.has(b) || paid.get(a) !== refusal.get(b)) return fail();
}
