import { link, lstat, mkdtemp, realpath, rmdir, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { DAILY_ABOVE_CEILING_STROOPS, DAILY_CEILING_STROOPS, LIMIT_PERIOD_LEDGERS, NETWORK } from './config.js';
import { horizonTxUrl, labContractUrl } from './lab.js';
import { requireCheckedPair, type CheckedPaid, type CheckedRefusal } from './outcomes.js';

export type PublicOutput = Readonly<{ json: string; recap: string }>;

// No arbitrary paths, transport inputs, renderer callbacks, or unchecked receipt-file ingestion.
// Returns an inert public document to the local supervisor; never a trigger for a second run.
export function writePublicReceipt(a: CheckedPaid, b: CheckedRefusal): PublicOutput {
  requireCheckedPair(a, b);
  const json = JSON.stringify({
    version: 1, kind: 'public-testnet-outcome-record', network: NETWORK,
    runId: a.runId, proposalSha256: a.proposalSha256, merchantCeilingStroopsPerDay: DAILY_CEILING_STROOPS.toString(),
    periodLedgers: LIMIT_PERIOD_LEDGERS,
    capped: { account: a.account, deployTx: a.deployTx, adminTx: a.adminTx, ruleId: a.ruleId, status: 200,
      capStroopsPerPeriod: DAILY_CEILING_STROOPS.toString(), item: 'agent-report', payTo: a.payTo, asset: a.asset, amountStroops: a.amountStroops,
      tx: a.tx, ledger: a.ledger, feeSource: a.feeSource, feeStroops: a.feeStroops },
    aboveCeiling: { account: b.account, deployTx: b.deployTx, adminTx: b.adminTx, ruleId: b.ruleId, status: 403,
      capStroopsPerPeriod: DAILY_ABOVE_CEILING_STROOPS.toString(), apiError: '403: unbounded agent', apiReason: b.apiReason,
      interpretation: 'above this merchant\'s ceiling', settlementForThisAttempt: null },
  });
  const recap = [
    'Public Testnet receipt recap (read-only replay, not a new payment).',
    'A: HTTP 200; 0.1 test XLM; rule ' + a.ruleId + '; ledger ' + a.ledger + '; fee ' + a.feeStroops + ' stroops.',
    'A account: ' + labContractUrl(a.account) + ' (' + a.account + ')',
    'Settlement: ' + horizonTxUrl(a.tx) + ' (' + a.tx + ')',
    'B: HTTP 403; rule ' + b.ruleId + '; API: 403: unbounded agent (unbounded_agent).',
    'B is capped at 6 test XLM per period, above the merchant ceiling of 5. No settle request during this attempt.',
    'B account: ' + labContractUrl(b.account) + ' (' + b.account + ')',
    'The separate alternate-rule regression is an offline test, not a third payment.',
  ].join('\n');
  if (Buffer.byteLength(json, 'utf8') > 4096 || Buffer.byteLength(recap, 'utf8') > 2048) {
    throw new Error('Public receipt exceeds the display budget');
  }
  return Object.freeze({ json, recap });
}

export async function persistPublicReceipt(directory: string, a: CheckedPaid, b: CheckedRefusal): Promise<PublicOutput> {
  const out = writePublicReceipt(a, b);
  // directory is a private, supervisor-created cloud run directory, never a packet/form field.
  let staging: string | undefined;
  try {
    if (!isAbsolute(directory) || resolve(directory) !== directory || await realpath(directory) !== directory ||
        !(await lstat(directory)).isDirectory()) throw new Error();
    staging = await mkdtemp(join(directory, '.public-receipt-'));
    const temp = join(staging, 'new.json');
    await writeFile(temp, out.json, { flag: 'wx', mode: 0o600, encoding: 'utf8' });
    // Atomic publication, never replaces a previous receipt or follows an existing destination symlink.
    await link(temp, join(directory, 'public-testnet-receipt.json'));
    return out;
  } catch { throw new Error('Public receipt was not newly saved'); }
  finally {
    if (staging) {
      await unlink(join(staging, 'new.json')).catch(() => undefined);
      await rmdir(staging).catch(() => undefined);
    }
  }
}
