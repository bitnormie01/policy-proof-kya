import { describe, expect, it } from 'vitest';
import type { xdr } from '@stellar/stellar-sdk';
import { decodeRule, readRules } from '../src/rules';
import type { RpcLike, SimResult } from '../src/rpc';
import { ED25519_VERIFIER, SPENDING_LIMIT_POLICY, XLM_SAC } from '../src/constants';

const ACCOUNT = 'CC4MVWB4GU2M7HALDMBSIUEY5NDH6POS7AM7FUKPCMYFISTHLM7WJKKR';
const KEY = new Uint8Array(32).fill(5);

function nativeRule(id: number): Record<string, unknown> {
  return {
    id, name: `rule-${id}`, context_type: ['CallContract', XLM_SAC],
    signers: [['External', ED25519_VERIFIER, KEY]], signer_ids: [0],
    policies: [SPENDING_LIMIT_POLICY], policy_ids: [0], valid_until: null,
  };
}

function fakeRpc(answers: Map<number, SimResult>): RpcLike {
  return {
    latestLedger: async () => 100,
    readInstance: async () => null,
    simulateRead: async (_c: string, _m: string, args: xdr.ScVal[]) => {
      const first = args[0];
      const id = first && first.type === 'scvU32' ? first.u32 : -1;
      return answers.get(id) ?? { ok: false, error: 'HostError: Error(Contract, #3000)' };
    },
  };
}

describe('decodeRule', () => {
  it('decodes the native ContextRule shape', () => {
    expect(decodeRule(nativeRule(1))).toEqual({
      id: 1, contextType: 'CallContract', target: XLM_SAC, name: 'rule-1',
      signers: [{ kind: 'External', verifier: ED25519_VERIFIER, keyData: KEY }],
      policies: [SPENDING_LIMIT_POLICY], validUntil: null,
    });
  });
  it('decodes a Default rule with an expiry', () => {
    const r = decodeRule({ ...nativeRule(0), context_type: ['Default'], valid_until: 50 });
    expect(r.contextType).toBe('Default');
    expect(r.target).toBeNull();
    expect(r.validUntil).toBe(50);
  });
  it('throws on an unknown context type', () => {
    expect(() => decodeRule({ ...nativeRule(0), context_type: ['Other'] })).toThrow();
  });
});

describe('readRules', () => {
  it('reads every id, treats ContextRuleNotFound as a gap and sorts by id', async () => {
    const answers = new Map<number, SimResult>([
      [2, { ok: true, retval: nativeRule(2) }],
      [0, { ok: true, retval: nativeRule(0) }],
    ]);
    const res = await readRules(fakeRpc(answers), ACCOUNT, 3);
    expect(res.complete).toBe(true);
    expect(res.rules.map((r) => r.id)).toEqual([0, 2]);
  });
  it('marks the read incomplete on any other error', async () => {
    const answers = new Map<number, SimResult>([[0, { ok: false, error: 'HostError: Error(Storage, MissingValue)' }]]);
    const res = await readRules(fakeRpc(answers), ACCOUNT, 1);
    expect(res.complete).toBe(false);
  });
  it('marks the read incomplete when a rule does not decode', async () => {
    const answers = new Map<number, SimResult>([[0, { ok: true, retval: 'junk' }]]);
    expect((await readRules(fakeRpc(answers), ACCOUNT, 1)).complete).toBe(false);
  });
  it('reads nothing when NextId is 0', async () => {
    expect(await readRules(fakeRpc(new Map()), ACCOUNT, 0)).toEqual({ rules: [], complete: true });
  });
});
