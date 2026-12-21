import { VerifierUnavailableError } from './errors';
import type { RpcLike } from './rpc';

const refuse = (): never => { throw new VerifierUnavailableError('Read did not match pinned ledger'); };
const isLedger = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff;

// Correlates read-only metadata; not proof of RPC identity, chain inclusion, or authority.
// A caller must independently establish the official network, fresh tip, and data semantics.
export function pinReadsAtLedger(underlying: RpcLike, expected: number): RpcLike {
  if (!isLedger(expected)) return refuse();
  return Object.freeze<RpcLike>({
    async latestLedger() {
      const n = await underlying.latestLedger();
      if (n !== expected) return refuse();
      return n;
    },
    async readInstance(account) {
      const instance = await underlying.readInstance(account);
      // The unpinned null result lacks ledger metadata, so it cannot prove absence at this tip.
      if (!instance || instance.ledger !== expected) return refuse();
      return instance;
    },
    async simulateRead(contractId, method, args) {
      const result = await underlying.simulateRead(contractId,method,args);
      // This includes missing-rule diagnostics: stale gaps cannot mean a complete rule scan.
      if (result.latestLedger !== expected) return refuse();
      return result;
    },
  });
}
