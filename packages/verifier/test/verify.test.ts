import { createECDH } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { xdr } from '@stellar/stellar-sdk';
import { inspectAccountWith, verifyPayerWith } from '../src/verify';
import { VerifierUnavailableError } from '../src/errors';
import type { RpcLike, SimResult } from '../src/rpc';
import type { InstanceRead } from '../src/types';
import {
  ACCOUNT_WASM_HASH, ED25519_VERIFIER, SPENDING_LIMIT_POLICY, WEBAUTHN_VERIFIER, XLM_SAC,
} from '../src/constants';

const ACCOUNT = 'CC4MVWB4GU2M7HALDMBSIUEY5NDH6POS7AM7FUKPCMYFISTHLM7WJKKR';
const AGENT = new Uint8Array(32).fill(8);
const AGENT_KEY = `ed25519:${Buffer.from(AGENT).toString('hex')}`;
// A real P-256 point: the verifier rejects bytes that no signature could ever match.
const passkeyPoint = (): Uint8Array => {
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.alloc(32, 6));
  return Uint8Array.from(ecdh.getPublicKey());
};
const PASSKEY = passkeyPoint();

const RULES: Record<number, unknown> = {
  0: { id: 0, name: 'owner', context_type: ['Default'], signers: [['External', WEBAUTHN_VERIFIER, PASSKEY]], signer_ids: [0], policies: [], policy_ids: [], valid_until: null },
  1: { id: 1, name: 'agent-capped', context_type: ['CallContract', XLM_SAC], signers: [['External', ED25519_VERIFIER, AGENT]], signer_ids: [1], policies: [SPENDING_LIMIT_POLICY], policy_ids: [0], valid_until: null },
};

function fake(instance: InstanceRead | null, rules: Record<number, unknown>): RpcLike & { methods: string[] } {
  const methods: string[] = [];
  return {
    methods,
    latestLedger: async () => 777,
    readInstance: async () => instance,
    simulateRead: async (_c: string, method: string, args: xdr.ScVal[]): Promise<SimResult> => {
      methods.push(method);
      const latestLedger = instance?.ledger ?? 777;
      if (method === 'get_spending_limit_data') return { ok: true, retval: { spending_limit: 50000000n, period_ledgers: 17280 }, latestLedger };
      const a = args[0];
      const id = a && a.type === 'scvU32' ? a.u32 : -1;
      const rule = rules[id];
      return rule === undefined
        ? { ok: false, error: 'Error(Contract, #3000)', latestLedger } : { ok: true, retval: rule, latestLedger };
    },
  };
}

describe('verifyPayerWith', () => {
  it('reads the instance, every rule id and the limit, then passes', async () => {
    const rpc = fake({ wasmHash: ACCOUNT_WASM_HASH, nextId: 3, count: 2, ledger: 500 }, RULES);
    const v = await verifyPayerWith(rpc, { account: ACCOUNT, agentKeys: [AGENT_KEY], ruleIds: [1] });
    expect(v.ok).toBe(true);
    expect(v.evidence.ledger).toBe(500);
    expect(rpc.methods.filter((m) => m === 'get_context_rule')).toHaveLength(3);
    expect(rpc.methods.filter((m) => m === 'get_spending_limit_data')).toHaveLength(1);
  });
  it('refuses a non-contract payer without reading rules', async () => {
    const rpc = fake(null, RULES);
    const v = await verifyPayerWith(rpc, { account: ACCOUNT, agentKeys: [], ruleIds: [] });
    expect(v).toMatchObject({ ok: false, reason: 'untrusted_account', evidence: { ledger: 777 } });
    expect(rpc.methods).toEqual([]);
  });
  it('refuses NextId over 256 without reading rules', async () => {
    const rpc = fake({ wasmHash: ACCOUNT_WASM_HASH, nextId: 1000, count: 2, ledger: 500 }, RULES);
    const v = await verifyPayerWith(rpc, { account: ACCOUNT, agentKeys: [AGENT_KEY], ruleIds: [1] });
    expect(v).toMatchObject({ ok: false, reason: 'rules_unreadable' });
    expect(rpc.methods).toEqual([]);
  });
  it('uses the ceiling from the options', async () => {
    const rpc = fake({ wasmHash: ACCOUNT_WASM_HASH, nextId: 2, count: 2, ledger: 500 }, RULES);
    const v = await verifyPayerWith(rpc, { account: ACCOUNT, agentKeys: [AGENT_KEY], ruleIds: [1] }, { ceilingStroops: 10n });
    expect(v).toMatchObject({ ok: false, reason: 'unbounded_agent', evidence: { failedRuleId: 1 } });
  });
});

// Reads that straddle a ledger close could show two loose rules tightened in turn.
describe('one-ledger snapshot', () => {
  const INSTANCE = { wasmHash: ACCOUNT_WASM_HASH, nextId: 2, count: 2, ledger: 500 };
  const skewed = (stale: number): RpcLike => {
    let reads = 0;
    const base = fake(INSTANCE, RULES);
    return {
      ...base,
      async simulateRead(c, method, args) {
        const result = await base.simulateRead(c, method, args);
        return { ...result, latestLedger: ++reads <= stale ? 501 : 500 };
      },
    };
  };
  it('reads again when the answers came from different ledgers', async () => {
    const v = await verifyPayerWith(skewed(1), { account: ACCOUNT, agentKeys: [AGENT_KEY], ruleIds: [1] });
    expect(v.ok).toBe(true);
  });
  it('gives up rather than judge a mixed view', async () => {
    let reads = 0;
    const base = fake(INSTANCE, RULES);
    const alternating: RpcLike = {
      ...base,
      async simulateRead(c, method, args) {
        return { ...(await base.simulateRead(c, method, args)), latestLedger: 600 + (reads++ % 2) };
      },
    };
    await expect(inspectAccountWith(alternating, ACCOUNT)).rejects.toBeInstanceOf(VerifierUnavailableError);
  });
});
