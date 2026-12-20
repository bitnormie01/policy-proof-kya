import { DEFAULT_CEILING_STROOPS, DEFAULT_RPC_URL, DEFAULT_TIMEOUT_MS, MAX_RULE_IDS, SPENDING_LIMIT_POLICY } from './constants';
import { readLimit } from './limits';
import { createRpc, type RpcLike } from './rpc';
import { readRules } from './rules';
import { decide } from './verdict';
import type { ReadState, SpendingLimit, Verdict, VerifyInput, VerifyOptions } from './types';

export async function verifyPayerWith(rpc: RpcLike, input: VerifyInput, opts: VerifyOptions = {}): Promise<Verdict> {
  const ceilingStroops = opts.ceilingStroops ?? DEFAULT_CEILING_STROOPS;
  const instance = await rpc.readInstance(input.account);
  const ledger = instance?.ledger ?? (await rpc.latestLedger());
  const read: ReadState = { account: input.account, ledger, instance, rules: [], complete: false, limits: new Map() };
  const nextId = instance?.nextId;
  if (instance === null || nextId === null || nextId === undefined || nextId > MAX_RULE_IDS) {
    return decide(read, input, { ceilingStroops });
  }
  const { rules, complete } = await readRules(rpc, input.account, nextId);
  read.rules = rules;
  read.complete = complete;
  const limits = new Map<number, SpendingLimit | null>();
  for (const rule of rules) {
    if (rule.policies.includes(SPENDING_LIMIT_POLICY)) limits.set(rule.id, await readLimit(rpc, input.account, rule.id));
  }
  read.limits = limits;
  return decide(read, input, { ceilingStroops });
}

export function verifyPayer(input: VerifyInput, opts: VerifyOptions = {}): Promise<Verdict> {
  const rpc = createRpc(opts.rpcUrl ?? DEFAULT_RPC_URL, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  return verifyPayerWith(rpc, input, opts);
}
