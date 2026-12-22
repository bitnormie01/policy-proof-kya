import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodePaymentSignatureHeader } from '@x402/core/http';
import { afterEach, describe, expect, it } from 'vitest';
import { ACCOUNT_WASM_HASH, type DecodedPayment, type Verdict } from '@ppkya/verifier';
import { createShop } from '../src/server.js';
import { TabBook, type TabConfig, type TabDeps } from '../src/tab.js';
import { listen, type Running } from './fixtures/listen.js';
import { ACCOUNT, EVIDENCE, PASS, PAYMENT, refusal } from './fixtures/verdicts.js';

const CONFIG: TabConfig = {
  payTo: PAYMENT.payTo, asset: PAYMENT.asset, priceStroops: 1000000n, limitStroops: 3000000n, lifetimeSeconds: 900,
};

interface Chain {
  verdict: Verdict;
  balance: bigint;
  valid: boolean;
  settles: boolean;
  settled: string[];
}

// The header is real x402; its "transaction" string stands for the decoded fields the gate would read.
function voucher(amount: bigint, over: Partial<DecodedPayment> = {}): string {
  return encodePaymentSignatureHeader({
    x402Version: 2,
    accepted: {
      scheme: 'exact', network: 'stellar:testnet', asset: CONFIG.asset, payTo: CONFIG.payTo,
      amount: amount.toString(), maxTimeoutSeconds: 900, extra: {},
    },
    payload: { transaction: JSON.stringify({ ...PAYMENT, amount: amount.toString(), ...over }) },
  });
}

function world(): { chain: Chain; deps: TabDeps } {
  const chain: Chain = {
    verdict: { ok: true, evidence: { ...EVIDENCE, dailyTotalStroops: '50000000' } },
    balance: 200000000n, valid: true, settles: true, settled: [],
  };
  const deps: TabDeps = {
    decode: (header) => {
      const body = JSON.parse(Buffer.from(header, 'base64').toString('utf8')) as { payload: { transaction: string } };
      return JSON.parse(body.payload.transaction) as DecodedPayment;
    },
    verify: async () => chain.verdict,
    facilitator: {
      verify: async () => ({ isValid: chain.valid, invalidReason: 'simulation_failed' }),
      settle: async (_payload, requirements) => {
        if (!chain.settles) return { success: false, transaction: '', errorReason: 'simulation_failed' };
        chain.settled.push(requirements.amount);
        return { success: true, transaction: `tx-${chain.settled.length}` };
      },
    },
    balance: async () => chain.balance,
    latestLedger: async () => 900,
  };
  return { chain, deps };
}

describe('TabBook', () => {
  it('lends item after item against authorisations for the running total, then collects the last one once', async () => {
    const { chain, deps } = world();
    const tabs = new TabBook(CONFIG, deps);
    expect(tabs.requirements(ACCOUNT).amount).toBe('1000000');
    expect(await tabs.charge(voucher(1000000n))).toMatchObject({ ok: true, tab: { outstanding: '1000000', items: 1 } });
    expect(tabs.requirements(ACCOUNT).amount).toBe('2000000');
    expect(await tabs.charge(voucher(2000000n))).toMatchObject({ ok: true, tab: { outstanding: '2000000', items: 2 } });
    expect(chain.settled).toEqual([]);
    expect(await tabs.collect(ACCOUNT)).toMatchObject({ status: 'collected', transaction: 'tx-1' });
    expect(chain.settled).toEqual(['2000000']);
    expect(tabs.current(ACCOUNT)).toBeUndefined();
    expect(await tabs.collect(ACCOUNT)).toBeUndefined();
  });

  it('refuses a replayed total, a second nonce and a total over the limit', async () => {
    const { deps } = world();
    const tabs = new TabBook(CONFIG, deps);
    await tabs.charge(voucher(1000000n));
    expect(await tabs.charge(voucher(1000000n))).toMatchObject({ ok: false, status: 409, reason: 'wrong_total' });
    expect(await tabs.charge(voucher(2000000n, { nonce: '8' }))).toMatchObject({ ok: false, reason: 'wrong_nonce' });
    await tabs.charge(voucher(2000000n));
    await tabs.charge(voucher(3000000n));
    expect(await tabs.charge(voucher(4000000n))).toMatchObject({ ok: false, reason: 'tab_limit' });
  });

  it('serves one of two simultaneous requests for the same total', async () => {
    const { deps } = world();
    const tabs = new TabBook(CONFIG, deps);
    const results = await Promise.all([tabs.charge(voucher(1000000n)), tabs.charge(voucher(1000000n))]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });

  it('refuses when the account fails the check, keeping what was already owed', async () => {
    const { chain, deps } = world();
    const tabs = new TabBook(CONFIG, deps);
    await tabs.charge(voucher(1000000n));
    chain.verdict = refusal('unbounded_agent', '403: unbounded agent');
    expect(await tabs.charge(voucher(2000000n))).toMatchObject({ ok: false, status: 403, reason: 'unbounded_agent' });
    expect(tabs.current(ACCOUNT)?.outstanding).toBe('1000000');
  });

  it('lends only what a full day of the caps cannot take away', async () => {
    const { chain, deps } = world();
    chain.balance = 50000000n + 999999n;
    const tabs = new TabBook(CONFIG, deps);
    expect(await tabs.charge(voucher(1000000n))).toMatchObject({ ok: false, reason: 'insufficient_headroom' });
  });

  it('refuses a dry run that fails, a wrong recipient and an authorisation about to expire', async () => {
    const { chain, deps } = world();
    const tabs = new TabBook(CONFIG, deps);
    expect(await tabs.charge(voucher(1000000n, { payTo: ACCOUNT }))).toMatchObject({ ok: false, reason: 'bad_payment' });
    expect(await tabs.charge(voucher(1000000n, { expirationLedger: 920 }))).toMatchObject({ ok: false, reason: 'expires_too_soon' });
    chain.valid = false;
    expect(await tabs.charge(voucher(1000000n))).toMatchObject({ ok: false, reason: 'authorisation_rejected' });
  });

  it('refuses a payment signed under a rule that will have expired before collection', async () => {
    const { chain, deps } = world();
    if (chain.verdict.ok) {
      const [rule] = chain.verdict.evidence.rules;
      chain.verdict = { ok: true, evidence: {
        ...chain.verdict.evidence, rules: [{ ...(rule as NonNullable<typeof rule>), id: PAYMENT.ruleIds[0] ?? 0, validUntil: 950, expired: false }],
      } };
    }
    const tabs = new TabBook(CONFIG, deps);
    expect(await tabs.charge(voucher(1000000n))).toMatchObject({ ok: false, reason: 'rule_expires_first' });
  });

  it('tries a failed collection again, and keeps the nonce to itself', async () => {
    const { chain, deps } = world();
    const tabs = new TabBook(CONFIG, deps);
    await tabs.charge(voucher(1000000n));
    expect(JSON.stringify(tabs.list())).not.toContain('nonce');
    chain.settles = false;
    await tabs.collect(ACCOUNT);
    chain.settles = true;
    await tabs.collectExpiring();
    expect(tabs.list()).toMatchObject([{ status: 'collected' }]);
  });

  it('keeps a tab it could not collect and lends nothing more to that account', async () => {
    const { chain, deps } = world();
    const tabs = new TabBook(CONFIG, deps);
    await tabs.charge(voucher(1000000n));
    chain.settles = false;
    expect(await tabs.collect(ACCOUNT)).toMatchObject({ status: 'unpaid', error: 'simulation_failed' });
    expect(await tabs.charge(voucher(2000000n))).toMatchObject({ ok: false, reason: 'unpaid_tab' });
    chain.settles = true;
    expect(await tabs.collect(ACCOUNT)).toMatchObject({ status: 'collected' });
  });

  it('remembers what is owed across a restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tabs-'));
    try {
      const file = join(dir, 'tabs.json');
      await new TabBook(CONFIG, world().deps, file).charge(voucher(1000000n));
      expect(new TabBook(CONFIG, world().deps, file).current(ACCOUNT)?.outstanding).toBe('1000000');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('seller routes', () => {
  let running: Running | undefined;
  afterEach(async () => {
    await running?.close();
    running = undefined;
  });

  async function start(events: { upgraded: boolean } = { upgraded: false }): Promise<string> {
    const { deps } = world();
    const { app } = createShop(
      { port: 0, payTo: CONFIG.payTo, facilitatorUrl: 'http://127.0.0.1:9', rpcUrl: undefined, ceilingStroops: undefined },
      {
        gateDeps: deps, tabDeps: deps, payment: (_req, _res, next) => next(), log: () => undefined,
        report: async () => ({ item: 'network-fee-report' }),
        historySource: {
          oldestLedger: async () => 1,
          creation: async () => ({ contractId: ACCOUNT, wasmHash: ACCOUNT_WASM_HASH, ledger: 100 }),
          scan: async (_a, _b, _from, to) => ({ upgraded: events.upgraded, spenders: [], scannedTo: to }),
          allowance: async () => 0n,
        },
        inspect: async () => ({ verdict: PASS, balance: 5n }),
      },
    );
    running = await listen(app);
    return running.url;
  }

  it('quotes the next total with a 402, then serves against it', async () => {
    const url = await start();
    const quote = await fetch(`${url}/report?account=${ACCOUNT}`);
    expect(quote.status).toBe(402);
    expect(await quote.json()).toMatchObject({ accepts: [{ amount: '1000000' }], tab: null });
    const served = await fetch(`${url}/report`, { headers: { 'PAYMENT-SIGNATURE': voucher(1000000n) } });
    expect(await served.json()).toMatchObject({ resource: { item: 'network-fee-report' }, tab: { items: 1 } });
    const activity = (await (await fetch(`${url}/api/activity`)).json()) as { tabs: unknown[]; decisions: unknown[] };
    expect(activity.tabs).toHaveLength(1);
    expect(activity.decisions).toHaveLength(2);
  });

  const enroll = (url: string) => fetch(`${url}/api/enroll`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ account: ACCOUNT, createdBy: 'ab'.repeat(32) }),
  });
  const check = async (url: string) => (await fetch(`${url}/api/check?account=${ACCOUNT}`)).json();

  it('does not pass an account on the dashboard until it is enrolled', async () => {
    const url = await start();
    expect(await check(url)).toMatchObject({ balance: '5', enrolled: false, verdict: { ok: false, reason: 'unproven_history' } });
    expect((await enroll(url)).status).toBe(200);
    expect(await check(url)).toMatchObject({ enrolled: true, verdict: { ok: true } });
    expect((await fetch(`${url}/api/check?account=nope`)).status).toBe(400);
  });

  it('will not enrol an account whose code was replaced', async () => {
    const url = await start({ upgraded: true });
    expect((await enroll(url)).status).toBe(403);
    expect(await check(url)).toMatchObject({ verdict: { ok: false, reason: 'unproven_history' } });
  });

  it('does not let another website ask the seller to collect', async () => {
    const url = await start();
    const res = await fetch(`${url}/api/collect`, {
      method: 'POST', headers: { origin: 'https://example.com', 'content-type': 'application/json' }, body: '{}',
    });
    expect(res.status).toBe(403);
  });
});
