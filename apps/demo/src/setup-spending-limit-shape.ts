import { scValToNative, type xdr } from '@stellar/stellar-sdk';
import { DAILY_ABOVE_CEILING_STROOPS, DAILY_CEILING_STROOPS, LIMIT_PERIOD_LEDGERS } from './config.js';

type Role = 'capped' | 'aboveCeiling';
type Field = 'cached_total_spent' | 'period_ledgers' | 'spending_history' | 'spending_limit';
const fields = new Set<string>(['cached_total_spent', 'period_ledgers', 'spending_history', 'spending_limit']);
function fail(): never { throw new Error('Unexpected fresh spending-limit shape'); }

// Checks only the raw return value from the pinned v0.8.0 policy's
// get_spending_limit_data. The caller must independently bind the wallet,
// rule, contract and ledger. No authority, balance or remaining-credit proof.
export function inspectFreshSpendingLimit(result: xdr.ScVal, expectedRole: Role):
  Readonly<{ kind: 'read-only/fresh-spending-limit-shape-only'; role: Role }> {
  if (expectedRole !== 'capped' && expectedRole !== 'aboveCeiling') return fail();
  if (result.type !== 'scvMap' || result.map?.length !== fields.size) return fail();

  const vals = new Map<string, xdr.ScVal>();
  for (const { key, val } of result.map) {
    if (key.type !== 'scvSymbol') return fail();
    const name = key.sym.toString();
    if (!fields.has(name) || vals.has(name)) return fail();
    vals.set(name, val);
  }
  const get = (name: Field) => vals.get(name);
  const limit = get('spending_limit');
  const total = get('cached_total_spent');
  const period = get('period_ledgers');
  const history = get('spending_history');
  const expectedLimit = expectedRole === 'capped' ? DAILY_CEILING_STROOPS : DAILY_ABOVE_CEILING_STROOPS;
  if (limit?.type !== 'scvI128' || scValToNative(limit) !== expectedLimit ||
      total?.type !== 'scvI128' || scValToNative(total) !== 0n ||
      period?.type !== 'scvU32' || period.u32 !== LIMIT_PERIOD_LEDGERS ||
      history?.type !== 'scvVec' || history.vec?.length !== 0) return fail();

  return Object.freeze({ kind: 'read-only/fresh-spending-limit-shape-only', role: expectedRole });
}
