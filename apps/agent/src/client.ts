// An AI agent's wallet and shopping: it holds one key, which the account owner has capped, and nothing else.
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { Address, type Keypair, xdr } from '@stellar/stellar-sdk';
import { encodePaymentSignatureHeader } from '@x402/core/http';
import type { PaymentRequirements } from '@x402/core/types';
import { server, signTransfer } from '@ppkya/account';
import { formatAmount, signerKey, type Verdict } from '@ppkya/verifier';

export interface AgentConfig {
  key: Keypair;
  account: string;
  sellerUrl: string;
  /** The most this agent will agree to owe for one more item. */
  maxPriceStroops: bigint;
  /** Where the open tab is remembered. */
  stateFile?: string;
  /** The transaction that created the account, which a shop needs to start trusting its history. */
  createdBy?: string;
}

/** The last authorisation given to the seller: it can be collected until its nonce is spent or it expires. */
export interface OpenVoucher {
  nonce: string;
  owedStroops: string;
  expirationLedger: number;
  payTo: string;
}

export interface Shop {
  asset: string;
  assetLabel: string;
  payTo: string;
  priceStroops: string;
  tabLimitStroops: string;
  ceilingStroops: string;
}

export interface Wallet {
  account: string;
  agentKey: string;
  ruleId: number | null;
  balance: string | null;
  verdict: Verdict;
}

export type Purchase =
  | { ok: true; report: unknown; owed: string; items: number; status: string; transaction?: string }
  | { ok: false; status: number; reason: string; detail: string };

/** Has the chain already honoured an authorisation under this nonce? */
export async function nonceSpent(account: string, nonce: string): Promise<boolean> {
  const key = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: new Address(account).toScAddress(),
    key: xdr.ScVal.scvLedgerKeyNonce(new xdr.ScNonceKey({ nonce: BigInt(nonce) })),
    durability: xdr.ContractDataDurability.temporary,
  }));
  return (await server.getLedgerEntries(key)).entries.length > 0;
}

export interface Chain {
  nonceSpent(account: string, nonce: string): Promise<boolean>;
  latestLedger(): Promise<number>;
  sign: typeof signTransfer;
}

const testnet: Chain = {
  nonceSpent,
  latestLedger: async () => (await server.getLatestLedger()).sequence,
  sign: signTransfer,
};

const newNonce = (): string => (randomBytes(8).readBigUInt64BE() >> 1n).toString();

export class ShopAgent {
  private voucher: OpenVoucher | null = null;
  private enrolled = false;

  constructor(readonly config: AgentConfig, private readonly chain: Chain = testnet) {
    if (config.stateFile === undefined) return;
    try {
      this.voucher = JSON.parse(readFileSync(config.stateFile, 'utf8')) as OpenVoucher | null;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  private remember(voucher: OpenVoucher): void {
    this.voucher = voucher;
    if (this.config.stateFile === undefined) return;
    mkdirSync(dirname(this.config.stateFile), { recursive: true });
    writeFileSync(this.config.stateFile, JSON.stringify(voucher, null, 2));
  }

  private url(path: string): string {
    return new URL(path, this.config.sellerUrl).toString();
  }

  async shop(): Promise<Shop> {
    return (await (await fetch(this.url('/api/shop'))).json()) as Shop;
  }

  /** Introduce the account to the shop, once. A shop that refuses says why in the next answer. */
  private async enroll(): Promise<void> {
    const { account, createdBy } = this.config;
    if (this.enrolled || createdBy === undefined) return;
    const res = await fetch(this.url('/api/enroll'), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ account, createdBy }),
    });
    this.enrolled = res.ok;
  }

  async wallet(): Promise<Wallet> {
    await this.enroll();
    const res = await fetch(this.url(`/api/check?account=${this.config.account}`));
    const body = (await res.json()) as { verdict?: Verdict; balance: string | null; error?: string };
    if (body.verdict === undefined) throw new Error(body.error ?? `the seller answered HTTP ${res.status}`);
    const own = signerKey({ kind: 'Delegated', address: this.config.key.publicKey() });
    const mine = body.verdict.evidence.rules.filter((r) => !r.expired && r.signerKeys.includes(own));
    const rule = mine.find((r) => r.status === 'capped') ?? mine[0];
    return {
      account: this.config.account,
      agentKey: this.config.key.publicKey(),
      ruleId: rule?.id ?? null,
      balance: body.balance,
      verdict: body.verdict,
    };
  }

  /** What may still be collected from the last authorisation, if anything. */
  private async outstanding(): Promise<OpenVoucher | null> {
    const last = this.voucher;
    if (last === null) return null;
    if ((await this.chain.latestLedger()) > last.expirationLedger) return null;
    return (await this.chain.nonceSpent(this.config.account, last.nonce)) ? null : last;
  }

  /** Buy one report on the tab, by authorising the new total. */
  async buyReport(): Promise<Purchase> {
    const wallet = await this.wallet();
    if (wallet.ruleId === null) {
      return { ok: false, status: 403, reason: 'no_rule', detail: 'The account has no live rule for this agent’s key.' };
    }
    const quote = await fetch(this.url(`/report?account=${this.config.account}`));
    const required = ((await quote.json()) as { accepts?: PaymentRequirements[] }).accepts?.[0];
    if (quote.status !== 402 || required === undefined) throw new Error(`the shop did not quote a price (HTTP ${quote.status})`);

    // While an earlier authorisation can still be collected, the next one has to replace it, not add to it.
    const open = await this.outstanding();
    const owed = BigInt(open?.owedStroops ?? '0');
    const total = BigInt(required.amount);
    if (total - owed > this.config.maxPriceStroops || total <= owed || (open !== null && open.payTo !== required.payTo)) {
      return {
        ok: false, status: 409, reason: 'unexpected_total',
        detail: `The shop asked for ${formatAmount(total)} with ${formatAmount(owed)} already authorised; not signing.`,
      };
    }
    const nonce = open?.nonce ?? newNonce();
    // Capped by the agent, not the seller: one that outlived its own nonce record could be collected again.
    const lifetime = Math.min(Math.floor(required.maxTimeoutSeconds / 6), 200);
    const transaction = await this.chain.sign(
      { account: this.config.account, key: this.config.key, ruleId: wallet.ruleId },
      { payTo: required.payTo, stroops: total, asset: required.asset, nonce: BigInt(nonce), lifetime },
    );
    // From here the seller may hold it, whatever it answers.
    const signed = {
      nonce, payTo: required.payTo, expirationLedger: (await this.chain.latestLedger()) + lifetime,
    };
    this.remember({ ...signed, owedStroops: owed.toString() });
    const header = encodePaymentSignatureHeader({ x402Version: 2, accepted: required, payload: { transaction } });
    const res = await fetch(this.url('/report'), { headers: { 'PAYMENT-SIGNATURE': header } });
    const body = (await res.json()) as {
      resource?: unknown; reason?: string; detail?: string;
      tab?: { outstanding: string; items: number; status: string; transaction?: string };
    };
    if (res.status !== 200 || body.tab === undefined) {
      return { ok: false, status: res.status, reason: body.reason ?? 'refused', detail: body.detail ?? '' };
    }
    this.remember({ ...signed, owedStroops: total.toString() });
    const { outstanding, items, status, transaction: tx } = body.tab;
    return {
      ok: true, report: body.resource, owed: outstanding, items, status,
      ...(tx === undefined ? {} : { transaction: tx }),
    };
  }

  /** Ask the seller to collect the open tab now. */
  async settleTab(): Promise<{ status: string; owed: string; transaction?: string; error?: string }> {
    const res = await fetch(this.url('/api/collect'), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ account: this.config.account }),
    });
    const body = (await res.json()) as {
      error?: string; tab?: { status: string; outstanding: string; transaction?: string; error?: string };
    };
    if (body.tab === undefined) throw new Error(body.error ?? `HTTP ${res.status}`);
    const { status, outstanding, transaction, error } = body.tab;
    return {
      status, owed: outstanding,
      ...(transaction === undefined ? {} : { transaction }), ...(error === undefined ? {} : { error }),
    };
  }

  /**
   * Would the chain let this key move `stroops` to `to`? Signs a transfer and has the network run the
   * account's rules on it. Nothing is submitted.
   */
  async checkTransfer(to: string, stroops: bigint): Promise<{ allowed: boolean; chainError?: string }> {
    const wallet = await this.wallet();
    if (wallet.ruleId === null) return { allowed: false, chainError: 'no rule holds this key' };
    const shop = await this.shop();
    try {
      await this.chain.sign(
        { account: this.config.account, key: this.config.key, ruleId: wallet.ruleId },
        { payTo: to, stroops, asset: shop.asset },
      );
      return { allowed: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // The account's own error code says more than the host's "InvalidAction" around it.
      const code = /Error\(Contract, #\d+\)/.exec(message) ?? /Error\(\w+, #?\w+\)/.exec(message);
      return { allowed: false, chainError: code?.[0] ?? message.split('\n')[0] ?? 'refused' };
    }
  }
}
