import { mkdtemp, readFile, readdir, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { reconcilePaid, reconcileRefused } from '../src/outcomes.js';
import { persistPublicReceipt, writePublicReceipt } from '../src/public-output.js';
import { outcomeFixture } from './fixtures/outcome-facts.js';

function pair() {
  const { s, a, b, w, f, t } = outcomeFixture();
  return { aa: reconcilePaid(s, a, w, f), bb: reconcileRefused(s, b, t, w.nowMs), s };
}
describe('bounded public receipt and read-only recap', () => {
  it('serializes only fixed primitive fields, exact quantities and actual A outcome metadata', () => {
    const { aa, bb, s } = pair();
    const { json } = writePublicReceipt(aa, bb);
    expect(JSON.parse(json)).toEqual({
      version: 1, kind: 'public-testnet-outcome-record', network: 'stellar:testnet', runId: s.runId,
      proposalSha256: s.proposalSha256, merchantCeilingStroopsPerDay: '50000000', periodLedgers: 17280,
      capped: { account: aa.account, deployTx: aa.deployTx, adminTx: aa.adminTx, ruleId: 7, status: 200,
        capStroopsPerPeriod: '50000000', item: 'agent-report', payTo: aa.payTo, asset: aa.asset, amountStroops: '1000000',
        tx: aa.tx, ledger: aa.ledger, feeSource: aa.feeSource, feeStroops: '15000' },
      aboveCeiling: { account: bb.account, deployTx: bb.deployTx, adminTx: bb.adminTx, ruleId: 7, status: 403,
        capStroopsPerPeriod: '60000000', apiError: '403: unbounded agent', apiReason: 'unbounded_agent',
        interpretation: 'above this merchant\'s ceiling', settlementForThisAttempt: null },
    });
    expect(Buffer.byteLength(json)).toBeLessThanOrEqual(4096);
    expect(json).not.toContain(s.capped.agent);
    expect(json).not.toContain(s.aboveCeiling.agent);
  });

  it('renders a replay, raw public IDs and fixed Testnet links, without a new request or beneficiary assertion', () => {
    const { aa, bb } = pair();
    const result = writePublicReceipt(aa, bb);
    expect(writePublicReceipt(aa, bb)).toEqual(result);
    for (const text of ['read-only replay', aa.account, bb.account, aa.tx, '/transactions/' + aa.tx, 'HTTP 200',
      'HTTP 403', 'above the merchant ceiling', 'No settle request during this attempt', 'offline test']) {
      expect(result.recap).toContain(text);
    }
    expect(Buffer.byteLength(result.recap)).toBeLessThanOrEqual(2048);
  });

  it('publishes only the fixed public JSON once, without replacing existing files', async () => {
    const { aa, bb } = pair();
    const dir = await mkdtemp(join(tmpdir(), 'ppkya-outcome-'));
    const path = join(dir, 'public-testnet-receipt.json');
    try {
      const out = await persistPublicReceipt(dir, aa, bb);
      expect(await readFile(path, 'utf8')).toBe(out.json);
      await expect(persistPublicReceipt(dir, aa, bb)).rejects.toThrow('Public receipt was not newly saved');
      expect(await readdir(dir)).toEqual(['public-testnet-receipt.json']);
      expect(await readFile(path, 'utf8')).toBe(out.json);
    } finally {
      await unlink(path).catch(() => undefined);
      await rmdir(dir);
    }
  });

  it('does not render altered/injected, unvalidated or mixed-run records', () => {
    const { aa, bb } = pair();
    const c = { ...aa, headers: { private: 'MUST_NOT_LEAK' } };
    let called = false;
    const d = { ...bb, get xdr() { called = true; throw new Error('MUST_NOT_LEAK'); } };
    for (const fn of [() => writePublicReceipt(c, bb), () => writePublicReceipt(aa, d),
      () => writePublicReceipt({ ...aa }, { ...bb })]) expect(fn).toThrow('Demo evidence does not match this run');
    expect(called).toBe(false);
    const { s, b, t, w } = outcomeFixture();
    const other = { ...s, runId: 'a'.repeat(32) };
    const ab = reconcileRefused(other, b, { ...t, runId: other.runId }, w.nowMs);
    expect(() => writePublicReceipt(aa, ab)).toThrow();
  });
});
