// `pnpm demo`: the whole claim on Stellar Testnet, with throwaway keys and one real passkey.
import { mkdirSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { Keypair, scValToNative } from '@stellar/stellar-sdk';
import type { Express } from 'express';
import { createApp, createFacilitator } from '@ppkya/merchant';
import { ACCOUNT_WASM_HASH, DEFAULT_RPC_URL } from '@ppkya/verifier';
import {
  deployAccount, explorer, fundedKeypair, invokeOperation, server, simulate, submit, transferOperation, xlmBalance,
} from './chain.js';
import { preparePayment, signTransfer, type Agent } from './agent.js';
import { startPage, type Line, type Page } from './page.js';
import {
  accountConstructorArgs, authDigest, cappedRuleArgs, ed25519Signer, entryAddress, passkeySignature, passkeySigner,
  signedEntry,
} from './smart-account.js';

const XLM = 10_000_000n;
const CAP = 5n * XLM;
const CEILING = 5n * XLM;
const STRICT_CEILING = 1n * XLM;
const PRICE = 1_000_000n; // 0.1 XLM, the merchant's price
const APPROVAL_LEDGERS = 360; // about 30 minutes to answer the passkey prompt
const SPENDING_LIMIT_EXCEEDED = 'Error(Contract, #3221)'; // from the OpenZeppelin spending-limit policy
// Testnet state rent makes a smart-account payment cost several XLM in fees (53 to 61 XLM for an account's
// first payment when measured), far above the facilitator's 0.2 XLM default. Friendbot XLM pays for it.
const MAX_FEE_STROOPS = 1_000_000_000;

const results: Array<Line & { ok: boolean }> = [];
const contracts: Record<string, string> = {};
const identities: { merchant?: string; agents?: Record<string, { publicKey: string; ruleId: number }> } = {};
const transactions: Record<string, string> = {};

function check(page: Page, ok: boolean, text: string, href?: string): void {
  const line = href === undefined ? { text, ok } : { text, ok, href };
  results.push(line);
  page.log(line);
}

function note(page: Page, text: string, kind: 'tx' | 'contract', id: string): void {
  page.log({ text: `${text}: ${id}`, href: explorer(kind, id) });
}

async function listen(app: Express): Promise<{ url: string; server: Server }> {
  return new Promise((resolve, reject) => {
    const running = app.listen(0, '127.0.0.1', (error?: Error) => {
      const bound = running.address();
      if (error || bound === null || typeof bound !== 'object') return reject(error ?? new Error('no port'));
      resolve({ url: `http://127.0.0.1:${bound.port}`, server: running });
    });
  });
}

async function setUp(page: Page) {
  page.log({ text: 'Funding throwaway Testnet accounts with Friendbot…' });
  const [deployer, facilitator, merchant] = await Promise.all([fundedKeypair(), fundedKeypair(), fundedKeypair()]);
  const cappedKey = Keypair.random();
  const uncappedKey = Keypair.random();

  const { spki, credentialId } = await page.register();
  const owner = passkeySigner(spki, credentialId);

  async function account(name: string, label: string, args: ReturnType<typeof accountConstructorArgs>): Promise<string> {
    const deployed = await deployAccount(deployer, ACCOUNT_WASM_HASH, args);
    contracts[name] = deployed.contractId;
    transactions[`deploy_${name}`] = deployed.hash;
    note(page, label, 'contract', deployed.contractId);
    const funded = await submit(deployer, transferOperation(deployer.publicKey(), deployed.contractId, 10n * XLM));
    transactions[`fund_${name}`] = funded.hash;
    return deployed.contractId;
  }

  const capped = await account('cappedAccount', 'Account A, administered by your passkey', accountConstructorArgs(owner));
  const uncapped = await account('uncappedAccount', 'Account B, where the agent holds the only key',
    accountConstructorArgs(ed25519Signer(uncappedKey)));

  // The one thing only the owner can do: authorise the agent's rule and its spending limit.
  const args = cappedRuleArgs('agent-capped', ed25519Signer(cappedKey), CAP);
  const recorded = await simulate(invokeOperation(capped, 'add_context_rule', args));
  const entries = recorded.result?.auth ?? [];
  const at = entries.findIndex((entry) => entryAddress(entry) === capped);
  const entry = entries[at];
  if (!entry) throw new Error('the account did not ask for its own authorisation');
  const expiration = (await server.getLatestLedger()).sequence + APPROVAL_LEDGERS;
  const assertion = await page.approve(authDigest(capped, entry, expiration, [0]), credentialId);
  const signed = signedEntry(entry, expiration, [0], owner, passkeySignature(assertion));
  const approved = entries.map((other, i) => (i === at ? signed : other));
  const added = await submit(deployer, invokeOperation(capped, 'add_context_rule', args, approved));
  if (!added.returnValue) throw new Error('add_context_rule returned nothing');
  const ruleId = (scValToNative(added.returnValue) as { id: number }).id;
  transactions.approveCap = added.hash;
  note(page, `Passkey approval on chain: agent may spend ${CAP / XLM} XLM a day (rule ${ruleId})`, 'tx', added.hash);

  identities.merchant = merchant.publicKey();
  identities.agents = {
    capped: { publicKey: cappedKey.publicKey(), ruleId },
    uncapped: { publicKey: uncappedKey.publicKey(), ruleId: 0 },
  };
  return {
    facilitator,
    merchant,
    capped: { account: capped, key: cappedKey, ruleId } satisfies Agent,
    uncapped: { account: uncapped, key: uncappedKey, ruleId: 0 } satisfies Agent,
  };
}

interface Reply { status: number; reason: string | undefined; tx: string | undefined }

async function pay(url: string, header: string, headerName = 'PAYMENT-SIGNATURE'): Promise<Reply> {
  const res = await fetch(url, { headers: { [headerName]: header } });
  const body = (await res.json().catch(() => ({}))) as { reason?: string };
  const settled = res.headers.get('PAYMENT-RESPONSE');
  const tx = settled === null ? undefined
    : (JSON.parse(Buffer.from(settled, 'base64').toString('utf8')) as { transaction?: string }).transaction;
  return { status: res.status, reason: body.reason, tx };
}

async function scenarios(page: Page, world: Awaited<ReturnType<typeof setUp>>, servers: Server[]): Promise<void> {
  const quiet = (line: string): void => console.log(`    [server] ${line.split(' evidence=')[0]}`);
  const facilitator = await listen(createFacilitator({
    port: 0, secretKey: world.facilitator.secret(), rpcUrl: DEFAULT_RPC_URL, maxTransactionFeeStroops: MAX_FEE_STROOPS,
  }, quiet));
  servers.push(facilitator.server);
  const payTo = world.merchant.publicKey();
  async function merchantAt(ceilingStroops: bigint): Promise<string> {
    const app = await listen(createApp(
      { port: 0, payTo, facilitatorUrl: facilitator.url, rpcUrl: undefined, ceilingStroops }, { log: quiet },
    ));
    servers.push(app.server);
    return `${app.url}/paid`;
  }
  const shop = await merchantAt(CEILING);
  const strictShop = await merchantAt(STRICT_CEILING);

  page.log({ text: `Merchant serves only agents capped at ${CEILING / XLM} XLM a day or less.` });

  // 1. The capped agent pays and is served.
  const before = await xlmBalance(payTo);
  const good = await preparePayment(shop, world.capped);
  const served = await pay(shop, good.header);
  const paid = (await xlmBalance(payTo)) - before;
  if (served.tx) transactions.settlement = served.tx;
  const onChain = served.tx ? (await server.pollTransaction(served.tx, { attempts: 30 })).status : 'none';
  check(page, served.status === 200 && onChain === 'SUCCESS' && paid === PRICE,
    `Capped agent: HTTP ${served.status}, merchant received ${paid} stroops, transaction ${onChain}`,
    served.tx ? explorer('tx', served.tx) : undefined);

  // 2. The uncapped agent sends a payment x402 itself accepts, and is refused.
  const bad = await preparePayment(shop, world.uncapped);
  const facilitatorView = (await (await fetch(`${facilitator.url}/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ paymentPayload: bad.payload, paymentRequirements: bad.payload.accepted }),
  })).json()) as { isValid?: boolean };
  const held = await xlmBalance(payTo);
  const refused = await pay(shop, bad.header);
  check(page, facilitatorView.isValid === true && refused.status === 403 && refused.reason === 'unbounded_agent',
    `Uncapped agent: the facilitator calls its payment valid=${String(facilitatorView.isValid)}, `
    + `the merchant answers ${refused.status} ${refused.reason}`);

  // 3. The same payment through the older header that x402 also reads.
  const sneaky = await pay(shop, bad.header, 'X-PAYMENT');
  check(page, sneaky.status === 403 && (await xlmBalance(payTo)) === held,
    `Uncapped agent retries with X-PAYMENT: ${sneaky.status} ${sneaky.reason}, nothing moved`);

  // 4. Same agent and same on-chain rules, stricter merchant.
  const strict = await pay(strictShop, (await preparePayment(strictShop, world.capped)).header);
  check(page, strict.status === 403 && strict.reason === 'unbounded_agent' && (await xlmBalance(payTo)) === held,
    `Capped agent at a merchant with a ${STRICT_CEILING / XLM} XLM ceiling: ${strict.status} ${strict.reason}`);

  // 5. The cap the merchant relied on is enforced by the chain itself.
  let chainError = 'the transfer was accepted';
  try {
    await signTransfer(world.capped, payTo, CAP + XLM);
  } catch (err) {
    chainError = /Error\(Contract, #\d+\)/.exec(err instanceof Error ? err.message : String(err))?.[0] ?? 'an unnamed error';
  }
  check(page, chainError === SPENDING_LIMIT_EXCEEDED,
    `Capped agent tries to move ${(CAP + XLM) / XLM} XLM past its cap: the chain rejects it with ${chainError}`);
}

function writeReport(): string {
  mkdirSync('demo-output', { recursive: true });
  const path = `demo-output/run-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  const report = {
    network: 'stellar:testnet', ranAt: new Date().toISOString(), contracts, ...identities, transactions,
    checks: results.map(({ text, ok }) => ({ ok, text })),
  };
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);
  return path;
}

async function main(): Promise<void> {
  const servers: Server[] = [];
  const page = await startPage(Number(process.env.DEMO_PORT ?? 4020));
  try {
    await scenarios(page, await setUp(page), servers);
    const passed = results.length > 0 && results.every((r) => r.ok);
    page.log({ text: `${passed ? 'All' : 'Not all'} checks passed. Receipts: ${writeReport()}`, ok: passed });
    process.exitCode = passed ? 0 : 1;
  } catch (err) {
    page.log({ text: `Demo stopped: ${err instanceof Error ? err.message : String(err)}`, ok: false });
    process.exitCode = 1;
  } finally {
    page.finish();
    for (const s of servers) s.close();
    // Leave the page up long enough to show the result, then exit.
    setTimeout(() => page.close(), 4000).unref();
    await new Promise((resolve) => setTimeout(resolve, 4000));
    page.close();
  }
}

await main();
