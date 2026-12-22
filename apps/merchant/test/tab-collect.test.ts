import { encodePaymentSignatureHeader } from '@x402/core/http';
import type { PaymentPayload } from '@x402/core/types';
import { describe, expect, it } from 'vitest';
import type { DecodedPayment } from '@ppkya/verifier';
import { LEDGERS_PER_SETTLEMENT, TabBook, type TabConfig, type TabDeps } from '../src/tab.js';
import { ACCOUNT, EVIDENCE, PAYMENT } from './fixtures/verdicts.js';

const CONFIG: TabConfig = {
  payTo: PAYMENT.payTo, asset: PAYMENT.asset, priceStroops: 1000000n, limitStroops: 10000000n, lifetimeSeconds: 900,
};
/** What an upkeep run every 30 seconds sees go by. */
const UPKEEP_LEDGERS = 6;

function voucher(over: Partial<DecodedPayment> = {}): string {
  return encodePaymentSignatureHeader({
    x402Version: 2,
    accepted: {
      scheme: 'exact', network: 'stellar:testnet', asset: CONFIG.asset, payTo: CONFIG.payTo,
      amount: '1000000', maxTimeoutSeconds: 900, extra: {},
    },
    payload: { transaction: JSON.stringify({ ...PAYMENT, amount: '1000000', ...over }) },
  });
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A chain that honours each (account, nonce) once and no authorisation past its expiry, as Soroban does. */
function chain(ledgersPerSettle: number, settleMs = 0) {
  const state = { ledger: 900, used: new Set<string>(), settled: [] as string[], verifyDelays: [] as number[] };
  const read = (payload: PaymentPayload): DecodedPayment =>
    JSON.parse((payload.payload as { transaction: string }).transaction) as DecodedPayment;
  const good = (d: DecodedPayment): boolean =>
    !state.used.has(`${d.account}/${d.nonce}`) && (d.expirationLedger as number) >= state.ledger;
  const deps: TabDeps = {
    decode: (header) => {
      const body = JSON.parse(Buffer.from(header, 'base64').toString()) as { payload: { transaction: string } };
      return JSON.parse(body.payload.transaction) as DecodedPayment;
    },
    verify: async () => ({ ok: true, evidence: { ...EVIDENCE, dailyTotalStroops: '0' } }),
    balance: async () => 10n ** 12n,
    latestLedger: async () => state.ledger,
    facilitator: {
      verify: async (payload) => {
        const isValid = good(read(payload));
        await sleep(state.verifyDelays.shift() ?? 0);
        return { isValid, invalidReason: 'nonce used' };
      },
      settle: async (payload) => {
        const d = read(payload);
        if (!good(d)) return { success: false, transaction: '', errorReason: 'invalid' };
        await sleep(settleMs);
        state.ledger += ledgersPerSettle;
        state.used.add(`${d.account}/${d.nonce}`);
        state.settled.push(d.account);
        return { success: true, transaction: `tx-${state.settled.length}` };
      },
    },
  };
  return { state, deps };
}

const count = (tabs: TabBook, status: string): number => tabs.list().filter((t) => t.status === status).length;

async function upkeepUntil(tabs: TabBook, state: { ledger: number }, end: number): Promise<void> {
  for (; state.ledger <= end; state.ledger += UPKEEP_LEDGERS) await tabs.collectExpiring();
}

describe('one authorisation', () => {
  it('is served once, even when its copy waits out the collection', async () => {
    const { state, deps } = chain(1, 60);
    state.verifyDelays = [5, 30];
    const tabs = new TabBook(CONFIG, deps);
    const first = tabs.charge(voucher());
    const copy = tabs.charge(voucher());
    expect((await first).ok).toBe(true);
    const collecting = tabs.collect(ACCOUNT);
    expect(await copy).toMatchObject({ ok: false, reason: 'spent_nonce' });
    await collecting;
    expect(await tabs.charge(voucher())).toMatchObject({ ok: false, reason: 'spent_nonce' });
  });
});

describe('many tabs', () => {
  it.each([1, LEDGERS_PER_SETTLEMENT])(
    'takes only as many as it can collect, and collects all of them (%i ledgers a settlement)',
    async (ledgersPerSettle) => {
      const { state, deps } = chain(ledgersPerSettle);
      const tabs = new TabBook(CONFIG, deps);
      const results = [];
      for (let i = 0; i < 100; i++) results.push(await tabs.charge(voucher({ account: `acct${i}`, expirationLedger: 1050 })));
      const taken = results.filter((r) => r.ok).length;
      // 150 ledgers, less the margin, at three a settlement.
      expect(taken).toBe(40);
      expect(results[taken]).toMatchObject({ ok: false, status: 503, reason: 'shop_at_capacity' });

      await upkeepUntil(tabs, state, 1050);
      expect(count(tabs, 'collected')).toBe(taken);
      expect(count(tabs, 'unpaid')).toBe(0);
    },
  );

  it('does not take a short-lived tab that would push the ones behind it out of time', async () => {
    const { deps } = chain(1);
    const tabs = new TabBook(CONFIG, deps);
    for (let i = 0; i < 40; i++) await tabs.charge(voucher({ account: `acct${i}`, expirationLedger: 1050 }));
    expect(await tabs.charge(voucher({ account: 'late', expirationLedger: 970 })))
      .toMatchObject({ ok: false, reason: 'shop_at_capacity' });
  });

  it('settles the soonest to expire first, whatever order they are asked for in', async () => {
    const { state, deps } = chain(1, 5);
    const tabs = new TabBook(CONFIG, deps);
    for (const [account, expirationLedger] of [['third', 1050], ['fourth', 1060], ['second', 1000], ['first', 990]] as const) {
      await tabs.charge(voucher({ account, expirationLedger }));
    }
    await Promise.all(['third', 'fourth', 'second', 'first'].map((account) => tabs.collect(account)));
    // The one already being submitted cannot be overtaken.
    expect(state.settled).toEqual(['third', 'first', 'second', 'fourth']);
  });
});
