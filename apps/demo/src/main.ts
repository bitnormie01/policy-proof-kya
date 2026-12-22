// `pnpm demo`: owner, seller and agent on Stellar Testnet. `--auto` replaces the person with a software
// passkey so the whole run needs no browser.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { StrKey, type Keypair } from '@stellar/stellar-sdk';
import { decodePaymentSignatureHeader, encodePaymentSignatureHeader } from '@x402/core/http';
import type { PaymentPayload, PaymentRequirements } from '@x402/core/types';
import { explorer, preparePayment, signTransfer, softwarePasskey } from '@ppkya/account';
import { readBalance } from '@ppkya/verifier';
import { allowanceAccount, cappedAccount, soleKeyAccount, type BuiltAccount } from './accounts.js';
import { startAgent, type AgentProcess } from './mcp-agent.js';
import { AGENT_FILE, CAP, CEILING, PRICE, TAB_FILE, UNIT, createWorld, type World } from './world.js';

const AUTO = process.argv.includes('--auto');
const PERSON_WAIT_MS = 15 * 60 * 1000;
const SPENDING_LIMIT_EXCEEDED = 'Error(Contract, #3221)'; // from the OpenZeppelin spending-limit policy

const checks: Array<{ ok: boolean; text: string; tx?: string }> = [];
const transactions: Record<string, string> = {};

function check(ok: boolean, text: string, tx?: string): void {
  checks.push(tx === undefined ? { ok, text } : { ok, text, tx });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${text}${tx === undefined ? '' : `\n      ${explorer('tx', tx)}`}`);
}

const step = (text: string): void => console.log(`\n${text}`);

function openBrowser(url: string): void {
  if (process.env.NO_OPEN === '1') return;
  const [command, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(command as string, args as string[], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

/** Wait until the owner has made a change in the console. */
async function ownerDoes(world: World, action: string, ask: string): Promise<string> {
  console.log(`\n>>> In the owner console (${world.ownerUrl}): ${ask}`);
  const until = Date.now() + PERSON_WAIT_MS;
  while (Date.now() < until) {
    const made = world.owner.transactions.find((t) => t.action === action);
    if (made) return made.hash;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`nothing happened in the owner console within 15 minutes`);
}

/** The owner's two decisions: an account, then a cap for the agent. */
async function setUpOwner(world: World): Promise<string> {
  if (AUTO) {
    const passkey = softwarePasskey();
    await world.owner.register(passkey.spki, passkey.credentialId);
    const approval = await world.owner.prepare(
      { type: 'add_agent', agentKey: world.agentKey.publicKey(), capStroops: CAP.toString() },
    );
    await world.owner.approve(approval.id, passkey.assert(approval.challenge));
    autoRevoke = async () => {
      const revoke = await world.owner.prepare({ type: 'revoke', ruleId: 1 });
      await world.owner.approve(revoke.id, passkey.assert(revoke.challenge));
    };
  } else {
    openBrowser(world.ownerUrl);
    await ownerDoes(world, 'add_agent', 'create your passkey, then approve a 5 TESTUSD daily cap for the agent.');
  }
  const account = world.owner.account;
  if (account === null) throw new Error('the owner console has no account');
  for (const { action, hash } of world.owner.transactions) transactions[`owner_${action}`] = hash;
  return account;
}

let autoRevoke: (() => Promise<void>) | undefined;

interface Bought { ok: boolean; status: number | string; reason?: string; detail?: string; owed?: string; items?: number }
interface Settled { status: string; owed: string; transaction?: string; error?: string }

/** The first authorisation the seller was given, to try collecting it after the last one was collected. */
function voucherOnFile(account: string): { payload: PaymentPayload; requirements: PaymentRequirements } {
  const tabs = JSON.parse(readFileSync(TAB_FILE, 'utf8')) as Array<{
    account: string; voucher: { payload: PaymentPayload; requirements: PaymentRequirements };
  }>;
  const tab = tabs.find((t) => t.account === account);
  if (!tab) throw new Error('the seller has no authorisation on file');
  return tab.voucher;
}

async function facilitator<T>(world: World, path: 'verify' | 'settle', payload: PaymentPayload, requirements: PaymentRequirements): Promise<T> {
  const res = await fetch(`${world.facilitatorUrl}/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${world.facilitatorToken}` },
    body: JSON.stringify({ paymentPayload: payload, paymentRequirements: requirements }),
  });
  // An error answer must not read as the refusal a step is looking for.
  if (!res.ok) throw new Error(`the facilitator answered ${res.status} to /${path}`);
  return (await res.json()) as T;
}

const held = (world: World): Promise<bigint> => readBalance(world.asset, world.merchant.publicKey());

/** The demo's own buyers introduce their accounts to the shop, as the agent does for the owner's. */
async function enroll(world: World, built: BuiltAccount): Promise<void> {
  const res = await fetch(`${world.sellerUrl}/api/enroll`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ account: built.account, createdBy: built.transactions.deploy }),
  });
  if (!res.ok) console.log(`      (the shop would not enrol ${built.account}: ${await res.text()})`);
}

async function scenarios(world: World, agent: AgentProcess, account: string): Promise<Record<string, BuiltAccount>> {
  step('1. The agent buys on a tab: goods first, money later.');
  const wallet = await agent.call<{ shopWouldServe: boolean; refusal?: string }>('my_wallet');
  check(wallet.shopWouldServe, `The shop accepts the owner's account: every rule capped or passkey-only`);
  const bought: Bought[] = [await agent.call('buy_report')];
  const first = voucherOnFile(account);
  bought.push(await agent.call('buy_report'), await agent.call('buy_report'));
  check(bought.every((b) => b.ok) && bought[2]?.owed === '0.3' && (await held(world)) === 0n,
    `Three reports handed over, ${bought[2]?.owed} TESTUSD owed, nothing moved on chain yet`);

  step('2. The seller collects once.');
  const settled = await agent.call<Settled>('settle_tab');
  if (settled.transaction) transactions.settlement = settled.transaction;
  check(settled.status === 'collected' && (await held(world)) === 3n * PRICE,
    `One transaction paid for all three: the seller now holds 0.3 TESTUSD`, settled.transaction);
  const again = await facilitator<{ success: boolean; errorReason?: string }>(world, 'settle', first.payload, first.requirements);
  check(again.success === false && (await held(world)) === 3n * PRICE,
    `The seller tries to collect the first authorisation as well: refused (same nonce), still 0.3`);

  step('3. The agent is talked into sending the money elsewhere.');
  const stolen = await agent.call<{ allowed: boolean; chainError?: string }>('check_transfer', { to: StrKey.encodeContract(randomBytes(32)), amount: '10' });
  check(!stolen.allowed && stolen.chainError === SPENDING_LIMIT_EXCEEDED,
    `Moving 10 TESTUSD past the 5 a day cap: the chain itself refuses with ${stolen.chainError}`);

  step('4. A buyer hides a second, unlimited key next to the capped one.');
  // One after another: they share a fee payer, whose transactions are numbered in order.
  const trap = await cappedAccount(world, true);
  const sole = await soleKeyAccount(world);
  const control = await cappedAccount(world, false);
  const leftover = await allowanceAccount(world);
  for (const built of [trap, sole, control]) await enroll(world, built);
  const spare = trap.spare;
  if (!spare) throw new Error('no spare key');
  const drained = await signTransfer(
    { account: trap.account, key: spare.key, ruleId: spare.ruleId },
    { payTo: world.merchant.publicKey(), stroops: 50n * UNIT, asset: world.asset },
  ).then(() => true, () => false);
  check(drained, `The chain would let that second key move 50 TESTUSD, ten times the cap`);
  const buyAs = async (built: BuiltAccount): Promise<Bought> => {
    const other = await startAgent({
      AGENT_FILE, AGENT_ACCOUNT: built.account, AGENT_ACCOUNT_CREATED_BY: built.transactions.deploy ?? '',
    });
    return other.call<Bought>('buy_report').finally(() => other.close());
  };
  const refused = await buyAs(trap);
  check(!refused.ok && refused.status === 403 && refused.reason === 'unbounded_agent',
    `The shop refuses the capped key too: ${refused.status} ${refused.reason}. ${refused.detail}`);
  const stale = await buyAs(leftover);
  check(!stale.ok && stale.reason === 'unproven_history',
    `Spare key removed again, but it left an allowance behind: ${stale.status} ${stale.reason}`,
    leftover.transactions.approve);

  step('5. An agent that holds its account’s only key pays at once with plain x402.');
  const url = `${world.sellerUrl}/paid`;
  const bad = await preparePayment(url, { account: sole.account, key: world.agentKey, ruleId: 0 });
  const payload = decodePaymentSignatureHeader(bad.header);
  const view = await facilitator<{ isValid?: boolean }>(world, 'verify', payload, payload.accepted);
  const before = await held(world);
  const paid = await fetch(url, { headers: { 'X-PAYMENT': encodePaymentSignatureHeader(payload) } });
  const why = (await paid.json()) as { reason?: string };
  check(view.isValid === true && paid.status === 403 && why.reason === 'unbounded_agent' && (await held(world)) === before,
    `x402 calls its payment valid=${String(view.isValid)}; the shop answers ${paid.status} ${why.reason}, nothing moves`);

  step('6. The owner changes their mind.');
  const lent = await agent.call<Bought>('buy_report');
  check(lent.ok && lent.owed === '0.1', `One more report on a new tab: ${lent.owed} TESTUSD owed`);
  if (AUTO) await autoRevoke?.();
  else await ownerDoes(world, 'revoke', 'press Revoke on the agent’s rule.');
  const revoke = world.owner.transactions.find((t) => t.action === 'revoke');
  if (revoke) transactions.owner_revoke = revoke.hash;
  const after = await agent.call<Bought>('buy_report');
  const seen = (await (await fetch(`${world.sellerUrl}/api/check?account=${account}`)).json()) as { verdict: { reason?: string } };
  check(!after.ok && seen.verdict.reason === 'no_agent_rule',
    `After the revoke the agent’s key authorises nothing (${after.reason}) and the shop sees ${seen.verdict.reason}`,
    revoke?.hash);
  const lost = await agent.call<Settled>('settle_tab');
  check(lost.status === 'unpaid' && (await held(world)) === before,
    `The seller’s risk is real: the ${lost.owed} owed at the revoke can no longer be collected`);

  return { trap, sole, control, leftover };
}

function writeReport(world: World, account: string, others: Record<string, BuiltAccount>): string {
  mkdirSync('demo-output', { recursive: true });
  const path = `demo-output/run-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  for (const [name, built] of Object.entries(others)) {
    for (const [action, hash] of Object.entries(built.transactions)) transactions[`${name}_${action}`] = hash;
  }
  const report = {
    network: 'stellar:testnet',
    ranAt: new Date().toISOString(),
    ownerSigning: AUTO ? 'software passkey (unattended run)' : 'passkey in a browser',
    asset: { code: 'TESTUSD', contract: world.asset, note: 'a test asset issued by this run; no value' },
    merchant: world.merchant.publicKey(),
    agentKey: world.agentKey.publicKey(),
    allowanceSpender: others.leftover && 'spender' in others.leftover
      ? (others.leftover as { spender: Keypair }).spender.publicKey() : null,
    contracts: {
      ownerAccount: account,
      spareKeyAccount: others.trap?.account,
      soleKeyAccount: others.sole?.account,
      cappedAccount: others.control?.account,
      allowanceAccount: others.leftover?.account,
    },
    transactions,
    checks,
  };
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);
  return path;
}

async function main(): Promise<void> {
  const servers: Server[] = [];
  let agent: AgentProcess | undefined;
  try {
    const world = await createWorld(servers, {
      owner: Number(process.env.OWNER_PORT ?? 4020), seller: Number(process.env.SELLER_PORT ?? 4021),
    }, console.log);
    writeFileSync(AGENT_FILE, JSON.stringify({ secret: world.agentKey.secret(), sellerUrl: world.sellerUrl }, null, 2));
    console.log(`\nSeller console: ${world.sellerUrl}\nOwner console:  ${world.ownerUrl}`);
    console.log(`The shop takes TESTUSD (test asset) and serves agents capped at ${CEILING / UNIT} a day or less.`);
    if (AUTO) console.log('Unattended run: a software passkey stands in for the account owner.');

    const account = await setUpOwner(world);
    const createdBy = transactions.owner_create_account;
    writeFileSync(AGENT_FILE,
      JSON.stringify({ secret: world.agentKey.secret(), account, createdBy, sellerUrl: world.sellerUrl }, null, 2));
    console.log(`Owner's account: ${account}\n${explorer('contract', account)}`);

    agent = await startAgent({ AGENT_FILE });
    const others = await scenarios(world, agent, account);
    const passed = checks.every((c) => c.ok);
    console.log(`\n${passed ? 'All' : 'NOT all'} ${checks.length} checks passed. Receipts: ${writeReport(world, account, others)}`);
    process.exitCode = passed ? 0 : 1;
    if (!AUTO) {
      console.log('\nThe consoles stay open so you can look around. Press Ctrl+C to stop.');
      await new Promise(() => {});
    }
  } catch (err) {
    // The RPC client rejects with plain objects, which would otherwise print as [object Object].
    console.error(`Demo stopped: ${err instanceof Error ? err.message : JSON.stringify(err)}`);
    process.exitCode = 1;
  } finally {
    await agent?.close();
    for (const s of servers) {
      s.close();
      s.closeAllConnections();
    }
  }
}

await main();
