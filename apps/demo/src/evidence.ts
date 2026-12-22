// `pnpm verify:evidence`: re-check a recorded demo run from public Testnet data. No keys, no passkey.
import { readFileSync } from 'node:fs';
import { StrKey } from '@stellar/stellar-sdk';
import { verifyPayer } from '@ppkya/verifier';

const HORIZON_URL = 'https://horizon-testnet.stellar.org';
const XLM = 10_000_000n;

interface Run {
  ranAt: string;
  contracts: { cappedAccount: string; uncappedAccount: string };
  agents: { capped: { publicKey: string; ruleId: number }; uncapped: { publicKey: string; ruleId: number } };
  merchant: string;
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

interface Change { from?: string; to?: string; amount?: string }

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
  check(changes.some((c) => c.from === run.contracts.cappedAccount && c.to === run.merchant && c.amount === '0.1000000'),
    'the settlement moved 0.1 XLM from the capped account to the merchant');

  async function verdict(account: string, agent: { publicKey: string; ruleId: number }, ceiling: bigint) {
    const key = `ed25519:${Buffer.from(StrKey.decodeEd25519PublicKey(agent.publicKey)).toString('hex')}`;
    const v = await verifyPayer({ account, agentKeys: [key], ruleIds: [agent.ruleId] }, { ceilingStroops: ceiling, timeoutMs: 15000 });
    return v.ok ? 'served' : v.reason;
  }
  const { cappedAccount, uncappedAccount } = run.contracts;
  const capped = await verdict(cappedAccount, run.agents.capped, 5n * XLM);
  check(capped === 'served', `capped account ${cappedAccount} at a 5 XLM ceiling: ${capped}`);
  const strict = await verdict(cappedAccount, run.agents.capped, 1n * XLM);
  check(strict === 'unbounded_agent', `the same account at a 1 XLM ceiling: ${strict}`);
  const uncapped = await verdict(uncappedAccount, run.agents.uncapped, 5n * XLM);
  check(uncapped === 'unbounded_agent', `uncapped account ${uncappedAccount}: ${uncapped}`);

  console.log(failed === 0 ? '\nAll checks passed.' : `\n${failed} check(s) failed.`);
  process.exitCode = failed === 0 ? 0 : 1;
}

await main();
