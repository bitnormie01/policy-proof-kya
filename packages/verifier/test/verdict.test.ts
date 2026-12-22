import { createECDH } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk';
import { assessAccount, dailyEquivalent, decide, formatAmount } from '../src/verdict';
import {
  ACCOUNT_WASM_HASH, ED25519_VERIFIER, SPENDING_LIMIT_POLICY, WEBAUTHN_VERIFIER, XLM_SAC,
} from '../src/constants';
import type { DecodedRule, ReadState, SpendingLimit, VerifyInput } from '../src/types';

const ACCOUNT = 'CC4MVWB4GU2M7HALDMBSIUEY5NDH6POS7AM7FUKPCMYFISTHLM7WJKKR';
const OTHER_VERIFIER = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const agentKp = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 8));
const AGENT = Uint8Array.from(agentKp.rawPublicKey());
const AGENT_KEY = `ed25519:${Buffer.from(AGENT).toString('hex')}`;
// A real P-256 point: the verifier rejects bytes that no signature could ever match.
const passkeyPoint = (): Uint8Array => {
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.alloc(32, 6));
  return Uint8Array.from(ecdh.getPublicKey());
};
const PASSKEY = Uint8Array.from([...passkeyPoint(), 1, 2]);
const CEILING = { ceilingStroops: 1000000000n };
const DAY: SpendingLimit = { spendingLimitStroops: '50000000', periodLedgers: 17280 };
const INPUT: VerifyInput = { account: ACCOUNT, agentKeys: [AGENT_KEY], ruleIds: [1] };

const ownerRule: DecodedRule = {
  id: 0, contextType: 'Default', target: null, name: 'owner',
  signers: [{ kind: 'External', verifier: WEBAUTHN_VERIFIER, keyData: PASSKEY }], policies: [], validUntil: null,
};
const cappedRule: DecodedRule = {
  id: 1, contextType: 'CallContract', target: XLM_SAC, name: 'agent-capped',
  signers: [{ kind: 'External', verifier: ED25519_VERIFIER, keyData: AGENT }], policies: [SPENDING_LIMIT_POLICY], validUntil: null,
};
const unboundedRule: DecodedRule = {
  id: 2, contextType: 'Default', target: null, name: 'agent-unbounded',
  signers: [{ kind: 'External', verifier: ED25519_VERIFIER, keyData: AGENT }], policies: [], validUntil: null,
};

function state(rules: DecodedRule[], over: Partial<ReadState> = {}, limits: Array<[number, SpendingLimit | null]> = [[1, DAY]]): ReadState {
  return {
    account: ACCOUNT, ledger: 1000,
    instance: { wasmHash: ACCOUNT_WASM_HASH, nextId: rules.length === 0 ? 0 : Math.max(...rules.map((r) => r.id)) + 1, count: rules.length, ledger: 1000 },
    rules, complete: true, limits: new Map(limits), ...over,
  };
}

describe('decide', () => {
  it('passes a capped, human-backed agent and returns the evidence', () => {
    const v = decide(state([ownerRule, cappedRule]), INPUT, CEILING);
    expect(v.ok).toBe(true);
    expect(v.evidence.rules[1]?.limit).toEqual(DAY);
    expect(v.evidence.signedRuleIds).toEqual([1]);
    expect(v.evidence.failedRuleId).toBeNull();
  });
  it('refuses a plain G-account payer as untrusted_account', () => {
    const v = decide(state([], { instance: null }), { ...INPUT, account: agentKp.publicKey(), agentKeys: [] }, CEILING);
    expect(v).toMatchObject({ ok: false, reason: 'untrusted_account', error: '403: untrusted account' });
  });
  it('refuses a forked wasm hash as untrusted_account', () => {
    const s = state([ownerRule, cappedRule]);
    const v = decide({ ...s, instance: { ...(s.instance as NonNullable<ReadState['instance']>), wasmHash: '00'.repeat(32) } }, INPUT, CEILING);
    expect(v).toMatchObject({ ok: false, reason: 'untrusted_account' });
  });
  it('refuses a Count mismatch as rules_unreadable', () => {
    const s = state([ownerRule, cappedRule]);
    const v = decide({ ...s, instance: { ...(s.instance as NonNullable<ReadState['instance']>), count: 3 } }, INPUT, CEILING);
    expect(v).toMatchObject({ ok: false, reason: 'rules_unreadable', error: '403: rules unreadable' });
  });
  it('refuses an incomplete read or NextId over 256 as rules_unreadable', () => {
    expect(decide(state([ownerRule, cappedRule], { complete: false }), INPUT, CEILING)).toMatchObject({ reason: 'rules_unreadable' });
    const s = state([ownerRule, cappedRule]);
    const big = { ...s, instance: { ...(s.instance as NonNullable<ReadState['instance']>), nextId: 257 } };
    expect(decide(big, INPUT, CEILING)).toMatchObject({ reason: 'rules_unreadable' });
  });
  it('refuses a policy rule whose limit could not be read as rules_unreadable', () => {
    expect(decide(state([ownerRule, cappedRule], {}, [[1, null]]), INPUT, CEILING)).toMatchObject({ reason: 'rules_unreadable', evidence: { failedRuleId: 1 } });
  });
  it('catches a second unbounded rule for the same key after an id gap', () => {
    const v = decide(state([ownerRule, cappedRule, { ...unboundedRule, id: 4 }], {}), INPUT, CEILING);
    expect(v).toMatchObject({ ok: false, reason: 'unbounded_agent', error: '403: unbounded agent', evidence: { failedRuleId: 4 } });
  });
  it('passes when the unbounded rule has expired', () => {
    const v = decide(state([ownerRule, cappedRule, { ...unboundedRule, validUntil: 999 }]), INPUT, CEILING);
    expect(v.ok).toBe(true);
    expect(v.evidence.rules[2]?.expired).toBe(true);
  });
  it('catches the agent key as Delegated(G…)', () => {
    const delegated: DecodedRule = { ...unboundedRule, signers: [{ kind: 'Delegated', address: agentKp.publicKey() }] };
    expect(decide(state([ownerRule, cappedRule, delegated]), INPUT, CEILING)).toMatchObject({ reason: 'unbounded_agent', evidence: { failedRuleId: 2 } });
  });
  it('catches the agent key behind an unpinned verifier', () => {
    const other: DecodedRule = { ...unboundedRule, signers: [{ kind: 'External', verifier: OTHER_VERIFIER, keyData: AGENT }] };
    expect(decide(state([ownerRule, cappedRule, other]), INPUT, CEILING)).toMatchObject({ reason: 'unbounded_agent', evidence: { failedRuleId: 2 } });
  });
  it('refuses a limit over the ceiling', () => {
    const big: SpendingLimit = { spendingLimitStroops: '1000000001', periodLedgers: 17280 };
    expect(decide(state([ownerRule, cappedRule], {}, [[1, big]]), INPUT, CEILING)).toMatchObject({ reason: 'unbounded_agent', evidence: { failedRuleId: 1 } });
  });
  it('refuses a short period whose daily equivalent is over the ceiling', () => {
    const hourly: SpendingLimit = { spendingLimitStroops: '50000000', periodLedgers: 720 };
    expect(decide(state([ownerRule, cappedRule], {}, [[1, hourly]]), INPUT, CEILING)).toMatchObject({ reason: 'unbounded_agent' });
  });
  it('refuses a rule for a token other than XLM', () => {
    const other: DecodedRule = { ...cappedRule, target: SPENDING_LIMIT_POLICY };
    expect(decide(state([ownerRule, other]), INPUT, CEILING)).toMatchObject({ reason: 'unbounded_agent', evidence: { failedRuleId: 1 } });
  });
  it('adds up the daily caps of every rule that names the agent', () => {
    const second: DecodedRule = { ...cappedRule, id: 2, name: 'agent-capped-again' };
    const half: SpendingLimit = { spendingLimitStroops: '600000000', periodLedgers: 17280 };
    const v = decide(state([ownerRule, cappedRule, second], {}, [[1, half], [2, half]]), INPUT, CEILING);
    expect(v).toMatchObject({ ok: false, reason: 'unbounded_agent', evidence: { failedRuleId: null } });
  });
  it('passes two rules whose caps together stay within the ceiling', () => {
    const second: DecodedRule = { ...cappedRule, id: 2, name: 'agent-capped-again' };
    expect(decide(state([ownerRule, cappedRule, second], {}, [[1, DAY], [2, DAY]]), INPUT, CEILING).ok).toBe(true);
  });
  it('refuses a payment signed with a rule that does not name the agent', () => {
    expect(decide(state([ownerRule, cappedRule]), { ...INPUT, ruleIds: [0] }, CEILING))
      .toMatchObject({ ok: false, reason: 'unbounded_agent', evidence: { failedRuleId: 0 } });
    expect(decide(state([ownerRule, cappedRule]), { ...INPUT, ruleIds: [] }, CEILING)).toMatchObject({ ok: false });
  });
  it('counts a policy-only rule as open to the agent', () => {
    const open: DecodedRule = { ...unboundedRule, id: 2, signers: [], policies: [ED25519_VERIFIER] };
    expect(decide(state([ownerRule, cappedRule, open]), INPUT, CEILING))
      .toMatchObject({ ok: false, reason: 'unbounded_agent', evidence: { failedRuleId: 2 } });
  });
  it('refuses when no live rule holds the agent key', () => {
    expect(decide(state([ownerRule], {}, []), INPUT, CEILING)).toMatchObject({ reason: 'unbounded_agent', evidence: { failedRuleId: null } });
  });
  it('refuses when no Default rule holds a passkey', () => {
    expect(decide(state([cappedRule]), INPUT, CEILING)).toMatchObject({ reason: 'no_human_owner', error: '403: no human owner' });
  });
  it('refuses when the only passkey rule also holds the agent key', () => {
    const shared: DecodedRule = { ...ownerRule, signers: [...ownerRule.signers, { kind: 'External', verifier: ED25519_VERIFIER, keyData: AGENT }] };
    expect(decide(state([shared, cappedRule]), INPUT, CEILING)).toMatchObject({ reason: 'unbounded_agent', evidence: { failedRuleId: 0 } });
  });
});

// A rule for a key that did NOT sign this payment is still a way to spend from the account.
describe('rules for other keys', () => {
  const otherKp = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 9));
  const OTHER = Uint8Array.from(otherKp.rawPublicKey());
  const otherSigner = { kind: 'External' as const, verifier: ED25519_VERIFIER, keyData: OTHER };
  const refusedFor = (rule: DecodedRule, limits: Array<[number, SpendingLimit | null]> = [[1, DAY]]) =>
    expect(decide(state([ownerRule, cappedRule, rule], {}, limits), INPUT, CEILING))
      .toMatchObject({ ok: false, reason: 'unbounded_agent', evidence: { failedRuleId: rule.id } });

  it('refuses a second, uncapped rule for another key', () => {
    refusedFor({ ...unboundedRule, signers: [otherSigner] });
  });
  it('refuses an uncapped token rule for another key', () => {
    refusedFor({ ...unboundedRule, contextType: 'CallContract', target: XLM_SAC, signers: [otherSigner] });
  });
  it('refuses a rule that lets another key call the account itself', () => {
    refusedFor({ ...unboundedRule, contextType: 'CallContract', target: ACCOUNT, signers: [otherSigner] });
  });
  it('refuses a passkey rule that hands control to a policy', () => {
    refusedFor({ ...ownerRule, id: 2, policies: [ED25519_VERIFIER] });
  });
  it('refuses a passkey rule that also holds an ordinary key behind a policy', () => {
    refusedFor({ ...ownerRule, id: 2, signers: [...ownerRule.signers, otherSigner], policies: [ED25519_VERIFIER] });
  });
  it('refuses a capped rule that carries a second, unknown policy', () => {
    refusedFor({ ...cappedRule, id: 2, signers: [otherSigner], policies: [SPENDING_LIMIT_POLICY, ED25519_VERIFIER] },
      [[1, DAY], [2, DAY]]);
  });
  it('refuses a delegated signer outside a capped rule', () => {
    refusedFor({ ...unboundedRule, signers: [{ kind: 'Delegated', address: otherKp.publicKey() }] });
  });
  it('adds the cap of a rule for another key to the daily total', () => {
    const half: SpendingLimit = { spendingLimitStroops: '600000000', periodLedgers: 17280 };
    const second: DecodedRule = { ...cappedRule, id: 2, signers: [otherSigner] };
    expect(decide(state([ownerRule, cappedRule, second], {}, [[1, half], [2, half]]), INPUT, CEILING))
      .toMatchObject({ ok: false, reason: 'unbounded_agent', evidence: { failedRuleId: null } });
  });
});

describe('owner rule, asset and reasons', () => {
  it('needs an owner rule that never expires', () => {
    expect(decide(state([{ ...ownerRule, validUntil: 5000 }, cappedRule]), INPUT, CEILING))
      .toMatchObject({ ok: false, reason: 'no_human_owner' });
  });
  it('requires the caps to be on the asset the merchant is paid in', () => {
    const asset = 'CA6L3ETVTOQUTHEVX7SOMNJVZXKNTB6MJ7ER4GVM54BC3X8BGXJZTKQJ';
    const other: DecodedRule = { ...cappedRule, target: asset };
    expect(decide(state([ownerRule, other]), INPUT, { ...CEILING, asset }).ok).toBe(true);
    expect(decide(state([ownerRule, cappedRule]), INPUT, { ...CEILING, asset }))
      .toMatchObject({ ok: false, reason: 'unbounded_agent', evidence: { failedRuleId: 1 } });
  });
  it('gives every rule a status and a reason a person can read', () => {
    const v = decide(state([ownerRule, cappedRule, { ...unboundedRule, validUntil: 999 }]), INPUT, CEILING);
    expect(v.evidence.rules.map((r) => r.status)).toEqual(['owner', 'capped', 'expired']);
    expect(v.evidence.rules[1]?.why).toBe('May only transfer the payment asset, at most 5 a day.');
    expect(v.evidence.dailyTotalStroops).toBe('50000000');
  });
  it('formats stroops as a decimal', () => {
    expect([formatAmount(50000000n), formatAmount(1000000n), formatAmount(1n)]).toEqual(['5', '0.1', '0.0000001']);
  });
});

describe('passkey shape', () => {
  it('does not count bytes that are no curve point as an owner', () => {
    const junk: DecodedRule = {
      ...ownerRule,
      signers: [{ kind: 'External', verifier: WEBAUTHN_VERIFIER, keyData: Uint8Array.from([0x04, ...new Array<number>(64).fill(6)]) }],
    };
    expect(decide(state([junk, cappedRule]), INPUT, CEILING)).toMatchObject({ ok: false, evidence: { failedRuleId: 0 } });
  });
});

describe('assessAccount', () => {
  it('passes an account with a capped agent before any payment', () => {
    expect(assessAccount(state([ownerRule, cappedRule]), CEILING).ok).toBe(true);
  });
  it('refuses an account with no agent rule yet', () => {
    expect(assessAccount(state([ownerRule], {}, []), CEILING)).toMatchObject({ ok: false, reason: 'no_agent_rule' });
  });
  it('refuses any open rule, whoever holds it', () => {
    expect(assessAccount(state([ownerRule, cappedRule, unboundedRule]), CEILING))
      .toMatchObject({ ok: false, reason: 'unbounded_agent', evidence: { failedRuleId: 2 } });
  });
});

describe('dailyEquivalent', () => {
  it('multiplies the limit by the periods in a day, rounding up', () => {
    expect(dailyEquivalent({ spendingLimitStroops: '10', periodLedgers: 17280 })).toBe(10n);
    expect(dailyEquivalent({ spendingLimitStroops: '10', periodLedgers: 10000 })).toBe(20n);
  });
  it('returns null for a zero period or a non-positive limit', () => {
    expect(dailyEquivalent({ spendingLimitStroops: '10', periodLedgers: 0 })).toBeNull();
    expect(dailyEquivalent({ spendingLimitStroops: '0', periodLedgers: 17280 })).toBeNull();
  });
});
