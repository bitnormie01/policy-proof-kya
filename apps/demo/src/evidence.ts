// `pnpm verify:evidence`: re-check a recorded demo run from public Testnet data. No keys, no passkey.
import { readFileSync } from 'node:fs';
import { createHistorySource, inspectAccount, openHistory } from '@ppkya/verifier';

const HORIZON_URL = 'https://horizon-testnet.stellar.org';
const UNIT = 10_000_000n;

interface Run {
  ranAt: string;
  asset: { code: string; contract: string };
  merchant: string;
  contracts: Record<'ownerAccount' | 'spareKeyAccount' | 'soleKeyAccount' | 'cappedAccount' | 'allowanceAccount', string>;
  allowanceSpender: string;
  transactions: Record<string, string>;
}

let failed = 0;
function check(ok: boolean, text: string): void {
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${text}`);
}

async function horizon<T>(path: string): Promise<T> {
  const res = await fetch(`${HORIZON_URL}${path}`);
  if (!res.ok) throw new Error(`Horizon ${path}: HTTP ${res.status} (Testnet is reset from time to time)`);
  return (await res.json()) as T;
}

interface Change { from?: string; to?: string; amount?: string; asset_code?: string }

async function main(): Promise<void> {
  const path = process.argv[2] ?? 'docs/evidence/testnet-run.json';
  const run = JSON.parse(readFileSync(path, 'utf8')) as Run;
  console.log(`Checking ${path}, recorded ${run.ranAt}\n`);

  for (const [name, hash] of Object.entries(run.transactions)) {
    const tx = await horizon<{ successful: boolean; ledger: number }>(`/transactions/${hash}`);
    check(tx.successful, `${name} succeeded in ledger ${tx.ledger}: ${hash}`);
  }

  const ops = await horizon<{ _embedded: { records: Array<{ asset_balance_changes?: Change[] }> } }>(
    `/transactions/${run.transactions.settlement}/operations`,
  );
  const changes = ops._embedded.records.flatMap((r) => r.asset_balance_changes ?? []);
  check(changes.some((c) => c.from === run.contracts.ownerAccount && c.to === run.merchant
    && c.amount === '0.3000000' && c.asset_code === run.asset.code),
  `the settlement moved 0.3 ${run.asset.code} (a test asset) from the owner's account to the shop, in one transaction`);

  const asset = run.asset.contract;
  const verdict = async (account: string): Promise<string> => {
    const v = await inspectAccount(account, { asset, ceilingStroops: 5n * UNIT, timeoutMs: 20_000 });
    return v.ok ? 'served' : v.reason;
  };
  const expect = async (account: string, wanted: string, text: string): Promise<void> => {
    const got = await verdict(account);
    check(got === wanted, `${text} ${account}: ${got}`);
  };
  await expect(run.contracts.cappedAccount, 'served', 'capped account');
  await expect(run.contracts.spareKeyAccount, 'unbounded_agent', 'account with a hidden unlimited key');
  await expect(run.contracts.soleKeyAccount, 'unbounded_agent', 'account where the agent holds the only key');
  await expect(run.contracts.ownerAccount, 'no_agent_rule', 'owner’s account after the revoke');
  await expect(run.contracts.allowanceAccount, 'served', 'allowance account, judged by its rules alone,');

  const source = createHistorySource();
  const allowance = await source.allowance(asset, run.contracts.allowanceAccount, run.allowanceSpender);
  check(allowance > 0n, `…but ${run.allowanceSpender} can still take ${allowance / UNIT} ${run.asset.code} from it`);

  // Events are only kept for about a week, so the history checks can be repeated for that long.
  const creation = run.transactions.control_deploy;
  if (creation !== undefined) {
    const history = await openHistory(source, run.contracts.cappedAccount, asset, creation);
    if (!history.ok && history.detail.includes('older than')) {
      console.log('SKIP  history of the capped account: this run is older than the events RPC keeps');
    } else {
      check(history.ok, `the capped account's history is clean${history.ok ? '' : `: ${history.detail}`}`);
    }
  }

  console.log(failed === 0 ? '\nAll checks passed.' : `\n${failed} check(s) failed.`);
  process.exitCode = failed === 0 ? 0 : 1;
}

await main();
