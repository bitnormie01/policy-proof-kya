import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Address, StrKey, nativeToScVal, rpc, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { TESTNET_PASSPHRASE, XLM_SAC } from '../src/config.js';
import { reconcilePaid, reconcileRefused, requireCheckedPair } from '../src/outcomes.js';
import { committedSettlementTransfer, committedTransfer, decodeSettlement } from '../src/settlement.js';
import { outcomeFixture } from './fixtures/outcome-facts.js';

const policy = 'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5';
const event = (contractId: string, topics: xdr.ScVal[], data: xdr.ScVal) => new xdr.ContractEvent({
  ext: xdr.ExtensionPoint.v0(), type: xdr.ContractEventType.contract,
  contractId: new xdr.ContractId(StrKey.decodeContract(contractId)),
  body: xdr.ContractEventBody.v0(new xdr.ContractEventV0({ topics, data })),
});

describe('offline public outcome reconciliation', () => {
  it('joins only same-session A and B observations; public IDs rather than signer data survive', () => {
    const { s, a, b, w, f, t } = outcomeFixture();
    const aa = reconcilePaid(s, a, w, f);
    const bb = reconcileRefused(s, b, t, w.nowMs);
    expect(aa).toMatchObject({ ledger: 803, feeStroops: '15000', amountStroops: '1000000', tx: a.reportedTx });
    expect(bb).toMatchObject({ ruleId: 7, tx: null, apiReason: 'unbounded_agent' });
    expect(Object.isFrozen(aa) && Object.isFrozen(bb)).toBe(true);
    expect(() => requireCheckedPair(aa, bb)).not.toThrow();
    expect(() => requireCheckedPair({ ...aa }, bb)).toThrow();
    expect(() => requireCheckedPair(aa, reconcileRefused({ ...s, payTo: s.capped.agent, capped: {
      ...s.capped, agent: s.payTo } }, b, t, w.nowMs))).toThrow();
  });

  it('does not accept wrong roles, rule, hash, fixture-only fields or setup hash reuse as a purchase', () => {
    const { s, a, b, w, f } = outcomeFixture();
    for (const bad of [b, { ...a, account: b.account }, { ...a, signedRuleId: 8 },
      { ...a, reportedTx: 'e'.repeat(64) }, { ...a, headers: {} }]) {
      expect(() => reconcilePaid(s, bad, w, f)).toThrow();
    }
    expect(() => reconcilePaid(s, { ...a, reportedTx: s.capped.adminTx }, w, { ...f, hash: s.capped.adminTx })).toThrow();
    expect(() => reconcilePaid({ ...s, capped: { ...s.capped, limitStroops: 1n } }, a, w, f)).toThrow();
    expect(() => reconcilePaid({ ...s, aboveCeiling: { ...s.aboveCeiling, periodLedgers: 171 } }, a, w, f)).toThrow();
    expect(() => reconcilePaid({ ...s, aboveCeiling: s.capped }, a, w, f)).toThrow();
    expect(() => reconcilePaid({ ...s, facilitator: s.payTo }, a, w, f)).toThrow();
  });

  it('checks on-chain transaction source, amount, asset, destination, sender, observed signer and exact rule', () => {
    const { s, a, w, f } = outcomeFixture();
    for (const change of [{ feeSource: s.payTo }, { agent: s.aboveCeiling.agent }, { ruleId: 8 },
      { feeCharged: 0n }, { feeCharged: f.feeBid + 1n }, { feeBid: 2000001n },
      { passphrase: 'different network' }, { body: 'not public' }]) {
      expect(() => reconcilePaid(s, a, w, { ...f, ...change })).toThrow();
    }
    for (const field of ['event', 'invocation'] as const) {
      for (const change of [{ asset: s.capped.account }, { from: s.aboveCeiling.account }, { to: s.facilitator },
        { amount: 999999n }, { raw: {} }]) {
        expect(() => reconcilePaid(s, a, w, { ...f, [field]: { ...f[field], ...change } })).toThrow();
      }
    }
  });

  it('rejects stale, future and nonintegral timing; brackets settlement strictly after pre-request ledger', () => {
    const { s, a, w, f } = outcomeFixture();
    for (const change of [{ ledger: w.beforeLedger }, { ledger: w.afterLedger + 1 }, { latestLedger: f.ledger - 1 },
      { closeTimeSec: 9 }, { closeTimeSec: 45 }, { closeTimeSec: 41.5 }]) {
      expect(() => reconcilePaid(s, a, w, { ...f, ...change })).toThrow();
    }
    expect(() => reconcilePaid(s, a, { ...w, beforeLedger: 798 }, f)).toThrow();
    expect(() => reconcilePaid(s, a, { ...w, nowMs: s.expiresAtMs }, f)).toThrow();
  });

  it('requires exactly the B refusal and a scoped serial settle counter for this attempted request', () => {
    const { s, a, b, w, f, t } = outcomeFixture();
    for (const o of [a, { ...b, failedRuleId: 0 }, { ...b, account: s.capped.account }, { ...b, signedRuleId: 8 },
      { ...b, extra: f.hash }]) expect(() => reconcileRefused(s, o, t, w.nowMs)).toThrow();
    for (const change of [{ runId: '9'.repeat(32) }, { account: s.capped.account }, { settleAfter: 2 },
      { settleBefore: 0 }, { headers: {} }]) expect(() => reconcileRefused(s, b, { ...t, ...change }, w.nowMs)).toThrow();
    expect(() => reconcileRefused(s, b, t, s.expiresAtMs)).toThrow();
  });

  it('reads committed SDK operation events, not diagnostic events; rejects extra or ambiguous transfers', () => {
    const { f, s } = outcomeFixture();
    const topics = [xdr.ScVal.scvSymbol('transfer'), new Address(f.event.from).toScVal(),
      new Address(f.event.to).toScVal(), nativeToScVal('native', { type: 'string' })];
    const n = nativeToScVal(f.event.amount, { type: 'i128' });
    const e = event(XLM_SAC, topics, n);
    const p = event(policy, [xdr.ScVal.scvSymbol('spending_limit_enforced')], xdr.ScVal.scvVoid());
    expect(committedTransfer([[p, e]])).toEqual(f.event);
    for (const groups of [[], [[]], [[p]], [[e, e]], [[e], [e]], [[p, p, e]],
      [[event(s.aboveCeiling.account, topics, n)]], [[event(XLM_SAC, topics, xdr.ScVal.scvU32(1))]],
      [[event(XLM_SAC, [...topics.slice(0, 3), nativeToScVal('other', { type: 'string' })], n)]]]) {
      expect(() => committedTransfer(groups)).toThrow();
    }
  });

  it('binds the exact settlement event in v4 operation metadata to the recorded result', () => {
    const { f } = outcomeFixture();
    const base = JSON.parse(readFileSync(new URL('./fixtures/stellar-rpc-operation-commitment/get-transaction-v4.json',
      import.meta.url),'utf8')) as { resultXdr:string; resultMetaXdr:string };
    const sample = xdr.TransactionMeta.fromXdr(base.resultMetaXdr,'base64');
    if (sample.type !== 'v4' || !sample.v4.sorobanMeta) throw new Error('Expected v4 format fixture');
    const result = xdr.TransactionResult.fromXdr(base.resultXdr,'base64');
    const meta = sample.v4, soroban = sample.v4.sorobanMeta;
    const makeTransfer = (amount: bigint) => event(XLM_SAC,[xdr.ScVal.scvSymbol('transfer'),
      new Address(f.event.from).toScVal(),new Address(f.event.to).toScVal()],nativeToScVal(amount,{type:'i128'}));
    const committed = makeTransfer(f.event.amount);
    const returnValue = xdr.ScVal.scvVoid();
    const toMeta = (events:xdr.ContractEvent[]) => xdr.TransactionMeta.v4(new xdr.TransactionMetaV4({
      ...meta, operations:[new xdr.OperationMetaV2({...meta.operations[0],events})],
      sorobanMeta:new xdr.SorobanTransactionMetaV2({...soroban,returnValue}),
    }));
    const digest = createHash('sha256').update(new xdr.InvokeHostFunctionSuccessPreImage({
      returnValue,events:[committed],
    }).toXdr()).digest();
    const op = xdr.OperationResult.opInner(xdr.OperationResultTr.invokeHostFunction(
      xdr.InvokeHostFunctionResult.invokeHostFunctionSuccess(digest),
    ));
    const recorded = new xdr.TransactionResult({...result,result:xdr.TransactionResultResult.txSuccess([op])});
    expect(committedSettlementTransfer(recorded,toMeta([committed]))).toEqual(f.event);
    expect(() => committedSettlementTransfer(recorded,toMeta([makeTransfer(f.event.amount + 1n)]))).toThrow();
    expect(() => committedSettlementTransfer(recorded,toMeta([]))).toThrow();
    expect(() => committedSettlementTransfer(result,toMeta([committed]))).toThrow();
  });

  it('never upgrades a missing public transaction or network mismatch to confirmed success', () => {
    const { a } = outcomeFixture();
    const missing: rpc.Api.GetMissingTransactionResponse = {
      status: rpc.Api.GetTransactionStatus.NOT_FOUND, txHash: a.reportedTx, latestLedger: 805,
      latestLedgerCloseTime: 41, oldestLedger: 700, oldestLedgerCloseTime: 10 };
    for (const network of [TESTNET_PASSPHRASE, 'other']) {
      expect(() => decodeSettlement(network, a.reportedTx, missing)).toThrow('No matching confirmed Testnet settlement');
    }
  });
});
