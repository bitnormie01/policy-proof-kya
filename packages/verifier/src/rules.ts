import { xdr } from '@stellar/stellar-sdk';
import { CONTEXT_RULE_NOT_FOUND, MAX_IN_FLIGHT } from './constants';
import { signerFromNative } from './keys';
import type { RpcLike } from './rpc';
import type { DecodedRule } from './types';

const CONTEXT_TYPES = ['Default', 'CallContract', 'CreateContract', 'CreateContractExternalRef'] as const;

export function decodeRule(value: unknown): DecodedRule {
  if (typeof value !== 'object' || value === null) throw new Error('rule is not an object');
  const r = value as Record<string, unknown>;
  const ct = r.context_type;
  if (!Array.isArray(ct) || typeof ct[0] !== 'string') throw new Error('context_type is not an enum');
  const contextType = CONTEXT_TYPES.find((t) => t === ct[0]);
  if (contextType === undefined) throw new Error(`unknown context type ${String(ct[0])}`);
  const targetRaw: unknown = ct[1];
  const target = typeof targetRaw === 'string' ? targetRaw : null;
  if (typeof r.id !== 'number') throw new Error('id is not a number');
  if (!Array.isArray(r.signers) || !Array.isArray(r.policies)) throw new Error('signers or policies missing');
  const policies = r.policies.map((p: unknown) => {
    if (typeof p !== 'string') throw new Error('policy is not an address');
    return p;
  });
  const vu = r.valid_until;
  if (vu !== null && vu !== undefined && typeof vu !== 'number') throw new Error('valid_until is not a u32');
  return {
    id: r.id,
    contextType,
    target,
    name: typeof r.name === 'string' ? r.name : '',
    signers: r.signers.map((s: unknown) => signerFromNative(s)),
    policies,
    validUntil: typeof vu === 'number' ? vu : null,
  };
}

export interface RulesRead { rules: DecodedRule[]; complete: boolean }

export async function readRules(rpc: RpcLike, account: string, nextId: number): Promise<RulesRead> {
  const ids = Array.from({ length: nextId }, (_, i) => i);
  const found: DecodedRule[] = [];
  let complete = true;
  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < ids.length) {
      const id = ids[cursor++] as number;
      const res = await rpc.simulateRead(account, 'get_context_rule', [xdr.ScVal.scvU32(id)]);
      if (!res.ok) {
        if (!res.error.includes(CONTEXT_RULE_NOT_FOUND)) complete = false;
        continue;
      }
      try {
        const rule = decodeRule(res.retval);
        if (rule.id !== id) complete = false;
        else found.push(rule);
      } catch {
        complete = false;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(MAX_IN_FLIGHT, ids.length) }, () => worker()));
  found.sort((a, b) => a.id - b.id);
  return { rules: found, complete };
}
