import { describe, expect, it } from 'vitest';
import { Address, type xdr } from '@stellar/stellar-sdk';
import { decodeLimit, readLimit } from '../src/limits';
import type { RpcLike, SimResult } from '../src/rpc';
import { SPENDING_LIMIT_POLICY } from '../src/constants';

const ACCOUNT = 'CC4MVWB4GU2M7HALDMBSIUEY5NDH6POS7AM7FUKPCMYFISTHLM7WJKKR';

describe('decodeLimit', () => {
  it('reads spending_limit and period_ledgers', () => {
    expect(decodeLimit({ spending_limit: 50000000n, period_ledgers: 17280, buckets: [] })).toEqual({
      spendingLimitStroops: '50000000', periodLedgers: 17280,
    });
  });
  it('returns null on any other shape', () => {
    expect(decodeLimit(null)).toBeNull();
    expect(decodeLimit({ spending_limit: 5, period_ledgers: 1 })).toBeNull();
  });
});

describe('readLimit', () => {
  it('simulates get_spending_limit_data(rule id, account) on the pinned policy', async () => {
    const calls: Array<{ contractId: string; method: string; args: xdr.ScVal[] }> = [];
    const rpc: RpcLike = {
      latestLedger: async () => 1,
      readInstance: async () => null,
      simulateRead: async (contractId, method, args): Promise<SimResult> => {
        calls.push({ contractId, method, args });
        return { ok: true, retval: { spending_limit: 7n, period_ledgers: 100 } };
      },
    };
    expect(await readLimit(rpc, ACCOUNT, 4)).toEqual({ spendingLimitStroops: '7', periodLedgers: 100 });
    const call = calls[0];
    expect(call?.contractId).toBe(SPENDING_LIMIT_POLICY);
    expect(call?.method).toBe('get_spending_limit_data');
    expect(call?.args[0]?.type === 'scvU32' ? call.args[0].u32 : null).toBe(4);
    expect(call?.args[1] ? Address.fromScVal(call.args[1]).toString() : null).toBe(ACCOUNT);
  });
  it('returns null when the read fails', async () => {
    const rpc: RpcLike = {
      latestLedger: async () => 1,
      readInstance: async () => null,
      simulateRead: async (): Promise<SimResult> => ({ ok: false, error: 'HostError' }),
    };
    expect(await readLimit(rpc, ACCOUNT, 4)).toBeNull();
  });
});
