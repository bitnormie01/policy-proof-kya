import {
  Account, BASE_FEE, Contract, Networks, StrKey, TransactionBuilder, rpc, scValToNative, xdr,
} from '@stellar/stellar-sdk';
import { READ_SOURCE_ACCOUNT } from './constants';
import { VerifierUnavailableError } from './errors';
import type { InstanceRead } from './types';

export type SimResult = ({ ok: true; retval: unknown } | { ok: false; error: string }) & { latestLedger?: number };

export interface RpcLike {
  latestLedger(): Promise<number>;
  readInstance(account: string): Promise<InstanceRead | null>;
  simulateRead(contractId: string, method: string, args: xdr.ScVal[]): Promise<SimResult>;
}

export function decodeInstance(val: xdr.ScVal, ledger: number): InstanceRead | null {
  if (val.type !== 'scvContractInstance') return null;
  const exe = val.instance.executable;
  if (exe.type !== 'contractExecutableWasm') return null;
  let nextId: number | null = null;
  let count: number | null = null;
  for (const entry of val.instance.storage ?? []) {
    let key: unknown;
    let value: unknown;
    try {
      key = scValToNative(entry.key);
      value = scValToNative(entry.val);
    } catch {
      continue;
    }
    if (!Array.isArray(key) || key.length !== 1 || typeof value !== 'number') continue;
    if (key[0] === 'NextId') nextId = value;
    if (key[0] === 'Count') count = value;
  }
  return { wasmHash: Buffer.from(exe.wasmHash.value).toString('hex'), nextId, count, ledger };
}

function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new VerifierUnavailableError(`${what} took longer than ${ms} ms`)), ms);
  });
  return Promise.race([work, timeout])
    .catch((err: unknown) => {
      if (err instanceof VerifierUnavailableError) throw err;
      throw new VerifierUnavailableError(`${what} failed: ${err instanceof Error ? err.message : String(err)}`);
    })
    .finally(() => clearTimeout(timer));
}

export function createRpc(rpcUrl: string, timeoutMs: number): RpcLike {
  const server = new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith('http://') });
  return {
    async latestLedger() {
      const res = await withTimeout(server.getLatestLedger(), timeoutMs, 'getLatestLedger');
      return res.sequence;
    },
    async readInstance(account) {
      if (!StrKey.isValidContract(account)) return null;
      const key = new Contract(account).getFootprint();
      const res = await withTimeout(server.getLedgerEntries(key), timeoutMs, 'getLedgerEntries');
      const entry = res.entries[0];
      if (!entry || entry.val.type !== 'contractData') return null;
      return decodeInstance(entry.val.contractData.val, res.latestLedger);
    },
    async simulateRead(contractId, method, args) {
      const tx = new TransactionBuilder(new Account(READ_SOURCE_ACCOUNT, '0'), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
        .addOperation(new Contract(contractId).call(method, ...args))
        .setTimeout(30)
        .build();
      const sim = await withTimeout(server.simulateTransaction(tx), timeoutMs, `simulate ${method}`);
      if (rpc.Api.isSimulationError(sim)) return { ok: false, error: sim.error, latestLedger: sim.latestLedger };
      if (!sim.result) return { ok: false, error: `${method} returned no result`, latestLedger: sim.latestLedger };
      return { ok: true, retval: scValToNative(sim.result.retval), latestLedger: sim.latestLedger };
    },
  };
}
