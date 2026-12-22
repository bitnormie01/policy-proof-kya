// Post-paid tabs. The seller hands over each item before any money moves, against a signed authorisation for
// the running total. All authorisations of one tab share a Soroban nonce, so the chain can honour only one of
// them: the seller collects the latest, in a single transaction, and nobody can collect twice.
//
// The seller's risk is real and bounded: until it collects, the buyer can still make collection fail (the owner
// revokes the rule or empties the account, or the agent uses up its cap elsewhere). That is why the account is
// checked before every item and why the tab has a limit.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { decodePaymentSignatureHeader } from '@x402/core/http';
import type { PaymentPayload, PaymentRequirements } from '@x402/core/types';
import {
  NETWORK, PaymentDecodeError, VerifierUnavailableError, formatAmount, type DecodedPayment,
} from '@ppkya/verifier';
import type { GateDeps } from './gate.js';

export interface TabConfig {
  payTo: string;
  asset: string;
  priceStroops: bigint;
  /** The most the seller will let one account owe. */
  limitStroops: bigint;
  /** How long an authorisation may stay valid, in seconds. */
  lifetimeSeconds: number;
}

export interface TabDeps extends GateDeps {
  facilitator: {
    verify(payload: PaymentPayload, requirements: PaymentRequirements): Promise<{ isValid: boolean; invalidReason?: string }>;
    settle(payload: PaymentPayload, requirements: PaymentRequirements):
      Promise<{ success: boolean; transaction: string; errorReason?: string }>;
  };
  balance(account: string): Promise<bigint>;
  latestLedger(): Promise<number>;
  /** Whether a transaction the facilitator gave up waiting for did go through. */
  succeeded?(transaction: string): Promise<boolean>;
}

export interface Tab {
  account: string;
  outstanding: string;
  items: number;
  status: 'open' | 'collected' | 'unpaid';
  expirationLedger: number;
  openedAt: string;
  transaction?: string;
  error?: string;
}

interface StoredTab extends Tab {
  /** Kept from the public view: whoever knows it can spend it first. */
  nonce: string;
  /** A settlement that was submitted and not seen to finish. */
  submitted?: string;
  voucher: { payload: PaymentPayload; requirements: PaymentRequirements };
}

export interface TabRefusal {
  status: 400 | 402 | 403 | 409 | 503;
  reason: string;
  detail: string;
}

/** A refusal names the account the authorisation claimed to be from, when it could be read. */
export type ChargeResult = { ok: true; tab: Tab } | ({ ok: false; account?: string } & TabRefusal);

/** Ledgers an authorisation must still be valid for when it is taken, so there is time to collect it. */
export const MIN_COLLECT_LEDGERS = 60;

/** Ledgers one settlement is allowed, counted generously: they go one at a time. */
export const LEDGERS_PER_SETTLEMENT = 3;

/** Ledgers kept in hand beyond that, for the pause between upkeep runs and a retry. */
export const COLLECT_MARGIN_LEDGERS = MIN_COLLECT_LEDGERS / 2;

/** Ledgers that must be left to the n-th tab in line, the soonest to expire being the first. */
const needed = (n: number): number => COLLECT_MARGIN_LEDGERS + n * LEDGERS_PER_SETTLEMENT;

const refuse = (status: TabRefusal['status'], reason: string, detail: string): ChargeResult =>
  ({ ok: false, status, reason, detail });

/** A tab without the signed authorisation behind it, which only the shop keeps. */
function publicTab(stored: StoredTab): Tab {
  const tab: Partial<StoredTab> = { ...stored };
  delete tab.voucher;
  delete tab.nonce;
  delete tab.submitted;
  return tab as Tab;
}

export class TabBook {
  private readonly open = new Map<string, StoredTab>();
  private readonly closed: StoredTab[] = [];
  private readonly queue = new Map<string, Promise<unknown>>();
  /** The facilitator signs with one account, so settlements go one at a time, the soonest to expire first. */
  private readonly waiting: Array<{ expiry: number; run: () => Promise<void> }> = [];
  private settling = false;

  constructor(
    private readonly config: TabConfig,
    private readonly deps: TabDeps,
    /** Where to keep unsettled authorisations, so a restart does not forget what is owed. */
    private readonly file?: string,
  ) {
    if (file === undefined) return;
    try {
      for (const tab of JSON.parse(readFileSync(file, 'utf8')) as StoredTab[]) {
        if (tab.status === 'collected') this.closed.push(tab);
        else this.open.set(tab.account, tab);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  private save(): void {
    if (this.file === undefined) return;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify([...this.closed, ...this.open.values()], null, 2));
  }

  /** One thing at a time per account: two requests must not both be served against the same total. */
  private locked<T>(account: string, work: () => Promise<T>): Promise<T> {
    const next = (this.queue.get(account) ?? Promise.resolve()).then(work, work);
    this.queue.set(account, next.catch(() => undefined));
    return next;
  }

  private inTurn<T>(expiry: number, work: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      this.waiting.push({ expiry, run: () => work().then(resolve, reject) });
      this.waiting.sort((a, b) => a.expiry - b.expiry);
      void this.drain();
    });
  }

  private async drain(): Promise<void> {
    if (this.settling) return;
    this.settling = true;
    for (let next = this.waiting.shift(); next !== undefined; next = this.waiting.shift()) await next.run();
    this.settling = false;
  }

  /** Tabs still to be collected for the first time and still collectable, in the order they expire. */
  private due(ledger: number): StoredTab[] {
    return [...this.open.values()].filter((t) => t.status === 'open' && t.expirationLedger >= ledger)
      .sort((a, b) => a.expirationLedger - b.expirationLedger);
  }

  /**
   * A shop can settle only so many tabs before they expire. Refuse one that would leave itself, or a tab behind
   * it in line, too little time.
   */
  private full(account: string, expiry: number, ledger: number): Extract<ChargeResult, { ok: false }> | null {
    const line = this.due(ledger).filter((t) => t.account !== account).map((t) => t.expirationLedger);
    line.push(expiry);
    line.sort((a, b) => a - b);
    if (line.every((at, i) => at < expiry || at - ledger >= needed(i + 1))) return null;
    return {
      ok: false, status: 503, reason: 'shop_at_capacity',
      detail: 'The shop has too many tabs open to be sure of collecting another in time. Try again shortly.',
    };
  }

  list(): Tab[] {
    return [...this.open.values(), ...this.closed].map(publicTab).reverse();
  }

  current(account: string): Tab | undefined {
    const tab = this.open.get(account);
    return tab === undefined ? undefined : publicTab(tab);
  }

  /** What the next authorisation must say. */
  requirements(account: string | undefined): PaymentRequirements {
    const owed = BigInt((account === undefined ? undefined : this.open.get(account)?.outstanding) ?? '0');
    return {
      scheme: 'exact',
      network: NETWORK,
      asset: this.config.asset,
      payTo: this.config.payTo,
      amount: (owed + this.config.priceStroops).toString(),
      maxTimeoutSeconds: this.config.lifetimeSeconds,
      extra: { areFeesSponsored: true },
    };
  }

  /** Put one more item on the tab, if `header` authorises the new total and the account still passes. */
  async charge(header: string): Promise<ChargeResult> {
    let payment: DecodedPayment;
    let payload: PaymentPayload;
    try {
      payment = this.deps.decode(header);
      payload = decodePaymentSignatureHeader(header);
    } catch (err) {
      if (err instanceof PaymentDecodeError) return refuse(400, 'bad_payment', err.message);
      throw err;
    }
    try {
      const result = await this.take(payment, payload);
      return result.ok ? result : { ...result, account: payment.account };
    } catch (err) {
      if (err instanceof VerifierUnavailableError) {
        return { ok: false, status: 503, reason: 'verifier_unavailable', detail: err.message, account: payment.account };
      }
      throw err;
    }
  }

  /** Whether the authorisation is for exactly the next item on this account's tab. */
  private fits(payment: DecodedPayment):
    { ok: true; tab: StoredTab | undefined; requirements: PaymentRequirements } | Extract<ChargeResult, { ok: false }> {
    const { account, nonce, expirationLedger } = payment;
    const tab = this.open.get(account);
    const no = (status: TabRefusal['status'], reason: string, detail: string) =>
      ({ ok: false as const, status, reason, detail });
    // The chain honours a nonce once: anything more lent against a collected one could never be paid.
    if (this.closed.some((t) => t.account === account && t.nonce === nonce)) {
      return no(409, 'spent_nonce', 'That authorisation has been collected. Start a new tab with a new nonce.');
    }
    if (tab?.status === 'unpaid') {
      return no(402, 'unpaid_tab', `An earlier tab of ${formatAmount(BigInt(tab.outstanding))} could not be collected.`);
    }
    const requirements = this.requirements(account);
    const total = BigInt(requirements.amount);
    if (payment.asset !== this.config.asset || payment.payTo !== this.config.payTo || nonce === null || expirationLedger === null) {
      return no(400, 'bad_payment', 'The authorisation is not for this shop and its asset.');
    }
    if (BigInt(payment.amount) !== total) {
      return no(409, 'wrong_total', `The authorisation must be for the new total, ${formatAmount(total)}.`);
    }
    if (tab !== undefined && tab.nonce !== nonce) {
      return no(409, 'wrong_nonce', 'A second nonce would let both authorisations be collected.');
    }
    if (total > this.config.limitStroops) {
      return no(402, 'tab_limit', `This shop lends at most ${formatAmount(this.config.limitStroops)}.`);
    }
    return { ok: true, tab, requirements };
  }

  // Everything slow happens before the account's lock is taken, so that requests nobody can pay for never
  // hold up a collection.
  private async take(payment: DecodedPayment, payload: PaymentPayload): Promise<ChargeResult> {
    const first = this.fits(payment);
    if (!first.ok) return first;
    const { account } = payment;
    const nonce = payment.nonce as string;
    const expirationLedger = payment.expirationLedger as number;
    const total = BigInt(first.requirements.amount);
    const ledger = await this.deps.latestLedger();
    if (expirationLedger - ledger < MIN_COLLECT_LEDGERS) {
      return refuse(402, 'expires_too_soon', 'The authorisation expires before the shop could collect it.');
    }
    const busy = this.full(account, expirationLedger, ledger);
    if (busy !== null) return busy;

    const verdict = await this.deps.verify({ account, agentKeys: payment.agentKeys, ruleIds: payment.ruleIds });
    if (!verdict.ok) return refuse(403, verdict.reason, verdict.detail);
    const dying = verdict.evidence.rules.find((r) =>
      payment.ruleIds.includes(r.id) && r.validUntil !== null && r.validUntil < expirationLedger);
    if (dying !== undefined) {
      return refuse(402, 'rule_expires_first', `Rule ${dying.id} expires before the authorisation does.`);
    }

    // Even if the agent spends every cap in full elsewhere today, what it owes must still be there.
    const balance = await this.deps.balance(account);
    const headroom = balance - BigInt(verdict.evidence.dailyTotalStroops ?? '0');
    if (total > headroom) {
      return refuse(403, 'insufficient_headroom', `The account holds ${formatAmount(balance)}; after a full day of its `
        + `caps only ${formatAmount(headroom > 0n ? headroom : 0n)} is certain to remain.`);
    }

    // A dry run on chain: the signature, the cap that is left today and the balance.
    const checked = await this.deps.facilitator.verify(payload, first.requirements);
    if (!checked.isValid) {
      return refuse(402, 'authorisation_rejected', checked.invalidReason ?? 'the chain would not accept it');
    }

    return this.locked(account, async (): Promise<ChargeResult> => {
      // The tab may have moved while this request was being checked.
      const now = this.fits(payment);
      if (!now.ok) return now;
      const nowBusy = this.full(account, expirationLedger, ledger);
      if (nowBusy !== null) return nowBusy;
      const next: StoredTab = {
        account,
        nonce,
        outstanding: total.toString(),
        items: (now.tab?.items ?? 0) + 1,
        status: 'open',
        expirationLedger,
        openedAt: now.tab?.openedAt ?? new Date().toISOString(),
        voucher: { payload, requirements: now.requirements },
      };
      this.open.set(account, next);
      this.save();
      return { ok: true, tab: publicTab(next) };
    });
  }

  /** True when another item would not fit under the limit. */
  isFull(tab: Tab): boolean {
    return BigInt(tab.outstanding) + this.config.priceStroops > this.config.limitStroops;
  }

  /** Submit the latest authorisation. A failed attempt stays on the books and can be retried until it expires. */
  collect(account: string): Promise<Tab | undefined> {
    return this.locked(account, async () => {
      const tab = this.open.get(account);
      if (tab === undefined) return undefined;
      const earlier = tab.submitted !== undefined && (await this.deps.succeeded?.(tab.submitted)) === true;
      const submit = async (): Promise<Awaited<ReturnType<TabDeps['facilitator']['settle']>>> => (earlier ? { success: true, transaction: tab.submitted as string }
        : this.deps.facilitator.settle(tab.voucher.payload, tab.voucher.requirements));
      // A retry of a failed one gives way to every tab not yet tried.
      const result = await this.inTurn(tab.status === 'unpaid' ? Number.MAX_SAFE_INTEGER : tab.expirationLedger, submit);
      if (result.success) {
        const done: StoredTab = { ...tab, status: 'collected', transaction: result.transaction };
        delete done.error;
        this.open.delete(account);
        this.closed.push(done);
        this.save();
        return publicTab(done);
      }
      const unpaid: StoredTab = {
        ...tab, status: 'unpaid', error: result.errorReason ?? 'settlement failed',
        ...(result.transaction === '' ? {} : { submitted: result.transaction }),
      };
      this.open.set(account, unpaid);
      this.save();
      return publicTab(unpaid);
    });
  }

  /**
   * Collect the tabs that can no longer wait, and try failed ones again while they last: a settlement can fail
   * for a passing reason. The more tabs are open, the earlier this starts.
   */
  async collectExpiring(): Promise<void> {
    const ledger = await this.deps.latestLedger();
    const line = this.due(ledger);
    // Everything up to the last tab that is running short of time has to go now.
    let count = 0;
    line.forEach((tab, i) => { if (tab.expirationLedger - ledger < needed(i + 1)) count = i + 1; });
    const retries = [...this.open.values()].filter((t) => t.status === 'unpaid' && t.expirationLedger >= ledger);
    const failures: unknown[] = [];
    // One account's trouble must not stop the others being collected.
    await Promise.all([...line.slice(0, count), ...retries].map((tab) =>
      this.collect(tab.account).catch((err: unknown) => failures.push(err))));
    if (failures.length > 0) throw failures[0];
  }
}
