import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';
import { decodePaymentSignatureHeader } from '@x402/core/http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signerKey } from '@ppkya/verifier';
import { ShopAgent, type AgentConfig, type Chain } from '../src/client.js';

const KEY = Keypair.random();
const PRICE = 1000000n;
const dirs: string[] = [];

interface World {
  owed: bigint;
  payTo: string;
  price: bigint;
  refuse: boolean;
  mine: boolean;
  spent: Set<string>;
  ledger: number;
  signed: Array<{ stroops: bigint; nonce: string }>;
}

let world: World;

const chain: Chain = {
  nonceSpent: async (_account, nonce) => world.spent.has(nonce),
  latestLedger: async () => world.ledger,
  sign: async (_agent, transfer) => {
    world.signed.push({ stroops: transfer.stroops, nonce: String(transfer.nonce) });
    return 'signed-transaction';
  },
};

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status });

// A shop that quotes the running total and hands the report over for any signature, unless told to refuse.
async function shop(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  if (url.pathname === '/api/check') {
    const own = signerKey({ kind: 'Delegated', address: KEY.publicKey() });
    const rules = world.mine ? [{ id: 2, expired: false, status: 'capped', signerKeys: [own] }] : [];
    return json(200, { balance: '50000000', verdict: { ok: true, evidence: { rules } } });
  }
  const amount = (world.owed + world.price).toString();
  const header = new Headers(init?.headers).get('PAYMENT-SIGNATURE');
  if (header === null) {
    return json(402, { accepts: [{
      scheme: 'exact', network: 'stellar:testnet', asset: 'CASSET', payTo: world.payTo, amount,
      maxTimeoutSeconds: 900, extra: {},
    }] });
  }
  if (world.refuse) return json(403, { reason: 'unbounded_agent', detail: 'no limit' });
  world.owed = BigInt(decodePaymentSignatureHeader(header).accepted.amount);
  return json(200, { resource: 'report', tab: { outstanding: world.owed.toString(), items: 1, status: 'open' } });
}

function agent(over: Partial<AgentConfig> = {}): ShopAgent {
  return new ShopAgent({
    key: KEY, account: 'CACCOUNT', sellerUrl: 'http://shop.test', maxPriceStroops: PRICE, ...over,
  }, chain);
}

beforeEach(() => {
  world = {
    owed: 0n, payTo: 'GSELLER', price: PRICE, refuse: false, mine: true, spent: new Set(), ledger: 100, signed: [],
  };
  vi.stubGlobal('fetch', shop);
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('ShopAgent', () => {
  it('authorises the running total under one nonce, so only one of them can ever be collected', async () => {
    const buyer = agent();
    await buyer.buyReport();
    await buyer.buyReport();
    expect(world.signed.map((s) => s.stroops)).toEqual([PRICE, 2n * PRICE]);
    expect(world.signed[0]?.nonce).toBe(world.signed[1]?.nonce);
  });

  it('starts a new nonce once the chain shows the last one spent', async () => {
    const buyer = agent();
    await buyer.buyReport();
    world.spent.add(world.signed[0]?.nonce ?? '');
    world.owed = 0n;
    await buyer.buyReport();
    expect(world.signed[1]?.stroops).toBe(PRICE);
    expect(world.signed[1]?.nonce).not.toBe(world.signed[0]?.nonce);
  });

  it('does not sign for more than one item above what it already authorised', async () => {
    const buyer = agent();
    world.price = 3n * PRICE;
    expect(await buyer.buyReport()).toMatchObject({ ok: false, reason: 'unexpected_total' });
    expect(world.signed).toEqual([]);
  });

  it('will not move an open tab to another payee', async () => {
    const buyer = agent();
    await buyer.buyReport();
    world.payTo = 'GSOMEONEELSE';
    expect(await buyer.buyReport()).toMatchObject({ ok: false, reason: 'unexpected_total' });
    expect(world.signed).toHaveLength(1);
  });

  it('treats a refused authorisation as one the seller may still hold', async () => {
    const buyer = agent();
    world.refuse = true;
    expect(await buyer.buyReport()).toMatchObject({ ok: false, status: 403 });
    world.refuse = false;
    await buyer.buyReport();
    expect(world.signed[1]?.nonce).toBe(world.signed[0]?.nonce);
    expect(world.signed[1]?.stroops).toBe(PRICE);
  });

  it('remembers the open tab across restarts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ppkya-agent-'));
    dirs.push(dir);
    const stateFile = join(dir, 'tab.json');
    await agent({ stateFile }).buyReport();
    await agent({ stateFile }).buyReport();
    expect(world.signed[1]?.nonce).toBe(world.signed[0]?.nonce);
    expect(world.signed[1]?.stroops).toBe(2n * PRICE);
  });

  it('cannot buy with a key that has no rule on the account', async () => {
    world.mine = false;
    expect(await agent().buyReport()).toMatchObject({ ok: false, reason: 'no_rule' });
    expect(world.signed).toEqual([]);
  });
});
