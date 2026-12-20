import { describe, expect, it } from 'vitest';
import { createRpc } from '../src/rpc';
import { readRules } from '../src/rules';
import { ACCOUNT_WASM_HASH, DEFAULT_RPC_URL } from '../src/constants';

const REHEARSAL_WALLET = 'CC4MVWB4GU2M7HALDMBSIUEY5NDH6POS7AM7FUKPCMYFISTHLM7WJKKR';

describe('live testnet read (read-only, no keys)', () => {
  it('reads the rehearsal wallet instance and every rule id', async () => {
    const rpc = createRpc(process.env.STELLAR_RPC_URL ?? DEFAULT_RPC_URL, 15000);
    const instance = await rpc.readInstance(REHEARSAL_WALLET);
    expect(instance).not.toBeNull();
    expect(instance?.wasmHash).toBe(ACCOUNT_WASM_HASH);
    expect(typeof instance?.nextId).toBe('number');
    expect(typeof instance?.count).toBe('number');
    const res = await readRules(rpc, REHEARSAL_WALLET, instance?.nextId ?? 0);
    expect(res.complete).toBe(true);
    expect(res.rules).toHaveLength(instance?.count ?? -1);
    console.log(JSON.stringify({ instance, rules: res.rules.map((r) => ({ id: r.id, contextType: r.contextType, target: r.target, policies: r.policies, signers: r.signers.length })) }));
  }, 120000);
});
