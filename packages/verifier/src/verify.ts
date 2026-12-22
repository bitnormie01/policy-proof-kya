import { DEFAULT_CEILING_STROOPS, DEFAULT_RPC_URL, DEFAULT_TIMEOUT_MS, MAX_RULE_IDS, SPENDING_LIMIT_POLICY } from './constants';
import { VerifierUnavailableError } from './errors';
import { readLimit } from './limits';
import { createRpc, type RpcLike } from './rpc';
import { readRules } from './rules';
import { assessAccount, decide, type DecideOptions } from './verdict';
import type { ReadState, SpendingLimit, Verdict, VerifyInput, VerifyOptions } from './types';

const SNAPSHOT_ATTEMPTS = 5;

/** Reads through `rpc` and remembers which ledgers the answers came from. */
function tracked(rpc: RpcLike, ledgers: Set<number | undefined>): RpcLike {
  return {
    latestLedger: () => rpc.latestLedger(),
    async readInstance(account) {
      const instance = await rpc.readInstance(account);
      if (instance !== null) ledgers.add(instance.ledger);
      return instance;
    },
    async simulateRead(contractId, method, args) {
      const result = await rpc.simulateRead(contractId, method, args);
      ledgers.add(result.latestLedger);
      return result;
    },
  };
}

async function readState(rpc: RpcLike, account: string): Promise<ReadState> {
  const instance = await rpc.readInstance(account);
  const ledger = instance?.ledger ?? (await rpc.latestLedger());
  const read: ReadState = { account, ledger, instance, rules: [], complete: false, limits: new Map() };
  const nextId = instance?.nextId;
  if (instance === null || nextId === null || nextId === undefined || nextId > MAX_RULE_IDS) return read;
  const { rules, complete } = await readRules(rpc, account, nextId);
  const limits = new Map<number, SpendingLimit | null>(await Promise.all(rules
    .filter((rule) => rule.policies.includes(SPENDING_LIMIT_POLICY))
    .map(async (rule) => [rule.id, await readLimit(rpc, account, rule.id)] as const)));
  return { ...read, rules, complete, limits };
}

/**
 * Every value of the returned state was read at the same ledger. Without that, someone holding two loose
 * rules could tighten each one just while it is read, and no single moment would match what was seen.
 */
export async function readAccount(rpc: RpcLike, account: string): Promise<ReadState> {
  for (let attempt = 1; attempt <= SNAPSHOT_ATTEMPTS; attempt++) {
    const ledgers = new Set<number | undefined>();
    const read = await readState(tracked(rpc, ledgers), account);
    if (ledgers.size === 0 || (ledgers.size === 1 && !ledgers.has(undefined))) return read;
  }
  throw new VerifierUnavailableError('the ledger kept closing while the account was being read');
}

function decideOptions(opts: VerifyOptions): DecideOptions {
  return {
    ceilingStroops: opts.ceilingStroops ?? DEFAULT_CEILING_STROOPS,
    ...(opts.asset === undefined ? {} : { asset: opts.asset }),
  };
}

export async function verifyPayerWith(rpc: RpcLike, input: VerifyInput, opts: VerifyOptions = {}): Promise<Verdict> {
  return decide(await readAccount(rpc, input.account), input, decideOptions(opts));
}

export async function inspectAccountWith(rpc: RpcLike, account: string, opts: VerifyOptions = {}): Promise<Verdict> {
  return assessAccount(await readAccount(rpc, account), decideOptions(opts));
}

const rpcFor = (opts: VerifyOptions): RpcLike => createRpc(opts.rpcUrl ?? DEFAULT_RPC_URL, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);

export function verifyPayer(input: VerifyInput, opts: VerifyOptions = {}): Promise<Verdict> {
  return verifyPayerWith(rpcFor(opts), input, opts);
}

export function inspectAccount(account: string, opts: VerifyOptions = {}): Promise<Verdict> {
  return inspectAccountWith(rpcFor(opts), account, opts);
}
