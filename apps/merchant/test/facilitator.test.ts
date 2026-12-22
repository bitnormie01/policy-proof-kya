import { Keypair } from '@stellar/stellar-sdk';
import { afterEach, describe, expect, it } from 'vitest';
import { createFacilitator } from '../src/facilitator.js';
import { listen, type Running } from './fixtures/listen.js';

let running: Running | undefined;
const TOKEN = 'a-token-of-enough-length';

afterEach(async () => {
  await running?.close();
  running = undefined;
});

async function start(): Promise<string> {
  const app = createFacilitator(
    { port: 0, secretKey: Keypair.random().secret(), authToken: TOKEN, rpcUrl: undefined, maxTransactionFeeStroops: 2000000 },
    () => undefined,
  );
  running = await listen(app);
  return running.url;
}

describe('createFacilitator', () => {
  it('answers /health', async () => {
    const url = await start();
    const res = await fetch(`${url}/health`);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('lists the exact scheme on stellar testnet with sponsored fees', async () => {
    const url = await start();
    const res = await fetch(`${url}/supported`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { kinds: { scheme: string; network: string; extra?: Record<string, unknown> }[] };
    expect(body.kinds).toContainEqual(
      expect.objectContaining({ scheme: 'exact', network: 'stellar:testnet', extra: { areFeesSponsored: true } }),
    );
  });

  it.each(['/verify', '/settle'])('answers 400 on %s without a payment body', async (path) => {
    const url = await start();
    const res = await fetch(`${url}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'missing paymentPayload or paymentRequirements' });
  });

  it.each(['/verify', '/settle'])('answers 401 on %s to a caller without the token', async (path) => {
    const url = await start();
    for (const authorization of ['', 'Bearer not-the-token', TOKEN]) {
      const res = await fetch(`${url}${path}`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization }, body: '{}',
      });
      expect(res.status).toBe(401);
    }
  });
});
