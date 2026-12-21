import assert from 'node:assert/strict';
import { nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { it } from 'vitest';
import { inspectFreshSpendingLimit } from '../src/setup-spending-limit-shape.js';

const i128 = (n: bigint) => nativeToScVal(n, { type: 'i128' });
const symbol = (name: string) => xdr.ScVal.scvSymbol(name);
const entry = (key: xdr.ScVal, val: xdr.ScVal) => new xdr.ScMapEntry({ key, val });
type Field = 'cached_total_spent' | 'period_ledgers' | 'spending_history' | 'spending_limit';
const values = (cap = 50_000_000n): Record<Field, xdr.ScVal> => ({
  cached_total_spent: i128(0n),
  period_ledgers: xdr.ScVal.scvU32(17_280),
  spending_history: xdr.ScVal.scvVec([]),
  spending_limit: i128(cap),
});
const map = (patch: Partial<ReturnType<typeof values>> = {}) =>
  xdr.ScVal.scvMap(Object.entries({ ...values(), ...patch }).map(([key, val]) => entry(symbol(key), val)));
const fromWire = (scval: xdr.ScVal) => xdr.ScVal.fromXdr(scval.toXdr());
const fail = (scval: xdr.ScVal) => assert.throws(
  () => inspectFreshSpendingLimit(fromWire(scval), 'capped'), /Unexpected fresh spending-limit shape/,
);

it('accepts exact pristine current data for both roles after XDR round trip', () => {
  for (const [role, cap] of [['capped', 50_000_000n], ['aboveCeiling', 60_000_000n]] as const) {
    const observed = inspectFreshSpendingLimit(fromWire(map(values(cap))), role);
    assert.deepEqual(observed, { kind: 'read-only/fresh-spending-limit-shape-only', role });
    assert(Object.isFrozen(observed));
  }
});

it('rejects swapping the caps, a one-stroop change, and a wrong period', () => {
  fail(map({ spending_limit: i128(60_000_000n) }));
  fail(map({ spending_limit: i128(50_000_001n) }));
  fail(map({ spending_limit: i128(-50_000_000n) }));
  fail(map({ period_ledgers: xdr.ScVal.scvU32(17_281) }));
  assert.throws(() => inspectFreshSpendingLimit(fromWire(map()), 'aboveCeiling'));
});

it('rejects equivalent numeric values encoded with different raw tags', () => {
  fail(map({ period_ledgers: xdr.ScVal.scvI32(17_280) }));
  fail(map({ cached_total_spent: nativeToScVal(0n, { type: 'u128' }) }));
  fail(map({ spending_limit: nativeToScVal(50_000_000n, { type: 'i64' }) }));
});

it('rejects a nonzero total or any history without decoding arbitrary entries', () => {
  fail(map({ cached_total_spent: i128(1n) }));
  fail(map({ cached_total_spent: i128(-1n) }));
  fail(map({ spending_history: xdr.ScVal.scvVec([xdr.ScVal.scvMap([
    entry(symbol('amount'), i128(1n)), entry(symbol('ledger_sequence'), xdr.ScVal.scvU32(3)),
  ])]) }));
  fail(map({ spending_history: xdr.ScVal.scvVec(null) }));
  fail(map({ spending_history: xdr.ScVal.scvVoid() }));
});

it('rejects missing, extra, duplicate, unknown or string field names', () => {
  const rows = Object.entries(values()).map(([key, val]) => entry(symbol(key), val));
  fail(xdr.ScVal.scvMap(rows.slice(1)));
  fail(xdr.ScVal.scvMap([...rows, entry(symbol('extra'), xdr.ScVal.scvVoid())]));
  fail(xdr.ScVal.scvMap([...rows.slice(1), rows[1]]));
  fail(xdr.ScVal.scvMap([...rows.slice(1), entry(symbol('Cached_total_spent'), i128(0n))]));
  fail(xdr.ScVal.scvMap([...rows.slice(1), entry(xdr.ScVal.scvString('cached_total_spent'), i128(0n))]));
  fail(xdr.ScVal.scvMap(null));
  fail(xdr.ScVal.scvVec([]));
});
