import { Address } from '@stellar/stellar-sdk';
import { VerifierUnavailableError } from './errors';
import { createRpc, type RpcLike } from './rpc';
import { DEFAULT_RPC_URL, DEFAULT_TIMEOUT_MS } from './constants';

export async function readBalanceWith(rpc: RpcLike, token: string, holder: string): Promise<bigint> {
  const res = await rpc.simulateRead(token, 'balance', [new Address(holder).toScVal()]);
  if (!res.ok || typeof res.retval !== 'bigint') throw new VerifierUnavailableError('the balance could not be read');
  return res.retval;
}

export function readBalance(token: string, holder: string, rpcUrl = DEFAULT_RPC_URL): Promise<bigint> {
  return readBalanceWith(createRpc(rpcUrl, DEFAULT_TIMEOUT_MS), token, holder);
}
