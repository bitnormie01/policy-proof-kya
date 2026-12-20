import { Address, xdr } from '@stellar/stellar-sdk';
import { SPENDING_LIMIT_POLICY } from './constants';
import type { RpcLike } from './rpc';
import type { SpendingLimit } from './types';

export function decodeLimit(value: unknown): SpendingLimit | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.spending_limit !== 'bigint' || typeof v.period_ledgers !== 'number') return null;
  return { spendingLimitStroops: v.spending_limit.toString(), periodLedgers: v.period_ledgers };
}

export async function readLimit(rpc: RpcLike, account: string, ruleId: number): Promise<SpendingLimit | null> {
  const res = await rpc.simulateRead(SPENDING_LIMIT_POLICY, 'get_spending_limit_data', [
    xdr.ScVal.scvU32(ruleId),
    new Address(account).toScVal(),
  ]);
  return res.ok ? decodeLimit(res.retval) : null;
}
