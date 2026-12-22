import express, { type Request, type Response } from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { PaymentDecodeError, VerifierUnavailableError, type VerifyInput } from '@ppkya/verifier';
import { LEGACY_PAYMENT_HEADER, PAYMENT_HEADER, createGate, type GateDeps } from '../src/gate.js';
import { listen, type Running } from './fixtures/listen.js';
import { PASS, PAYMENT, refusal } from './fixtures/verdicts.js';

let running: Running | undefined;

afterEach(async () => {
  await running?.close();
  running = undefined;
});

async function start(deps: GateDeps): Promise<string> {
  const app = express();
  app.get('/paid', createGate(deps), (_req: Request, res: Response) => {
    res.status(299).json({ next: true, verdict: res.locals.verdict ?? null });
  });
  running = await listen(app);
  return `${running.url}/paid`;
}

const passDeps: GateDeps = { decode: () => PAYMENT, verify: async () => PASS };

describe('createGate', () => {
  it('exports the x402 v2 payment header name', () => {
    expect(PAYMENT_HEADER).toBe('PAYMENT-SIGNATURE');
  });

  it('calls next without a payment header', async () => {
    const url = await start({ decode: () => { throw new Error('not called'); }, verify: async () => PASS });
    const res = await fetch(url);
    expect(res.status).toBe(299);
    expect(await res.json()).toEqual({ next: true, verdict: null });
  });

  it('answers 400 when the payment cannot be decoded', async () => {
    const url = await start({ decode: () => { throw new PaymentDecodeError('bad'); }, verify: async () => PASS });
    const res = await fetch(url, { headers: { [PAYMENT_HEADER]: 'x' } });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'bad payment' });
  });

  it('answers 503 when the verifier is unavailable', async () => {
    const url = await start({
      decode: () => PAYMENT,
      verify: async () => { throw new VerifierUnavailableError('timeout'); },
    });
    const res = await fetch(url, { headers: { [PAYMENT_HEADER]: 'x' } });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'verifier unavailable' });
  });

  it.each([
    ['untrusted_account', '403: untrusted account'],
    ['rules_unreadable', '403: rules unreadable'],
    ['unbounded_agent', '403: unbounded agent'],
    ['no_human_owner', '403: no human owner'],
    ['no_agent_rule', '403: no agent rule'],
  ] as const)('answers 403 for %s with the error and the evidence', async (reason, error) => {
    const verdict = refusal(reason, error);
    const url = await start({ decode: () => PAYMENT, verify: async () => verdict });
    const res = await fetch(url, { headers: { [PAYMENT_HEADER]: 'x' } });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error, reason, detail: 'why', evidence: verdict.evidence });
  });

  it('gates a payment sent in the legacy X-PAYMENT header, which x402 also settles', async () => {
    const url = await start({ decode: () => PAYMENT, verify: async () => refusal('unbounded_agent', '403: unbounded agent') });
    const res = await fetch(url, { headers: { [LEGACY_PAYMENT_HEADER]: 'x' } });
    expect(res.status).toBe(403);
  });

  it('checks the same header x402 will settle when both are sent', async () => {
    let seen: string | undefined;
    const url = await start({ decode: (h) => { seen = h; return PAYMENT; }, verify: async () => PASS });
    await fetch(url, { headers: { [LEGACY_PAYMENT_HEADER]: 'legacy', [PAYMENT_HEADER]: 'current' } });
    expect(seen).toBe('current');
  });

  it('passes the decoded account, keys and rule ids to verify', async () => {
    let seen: VerifyInput | undefined;
    const url = await start({ decode: () => PAYMENT, verify: async (input) => { seen = input; return PASS; } });
    await fetch(url, { headers: { [PAYMENT_HEADER]: 'x' } });
    expect(seen).toEqual({ account: PAYMENT.account, agentKeys: PAYMENT.agentKeys, ruleIds: PAYMENT.ruleIds });
  });

  it('sets res.locals.verdict and calls next on a pass', async () => {
    const url = await start(passDeps);
    const res = await fetch(url, { headers: { [PAYMENT_HEADER]: 'x' } });
    expect(res.status).toBe(299);
    expect(await res.json()).toEqual({ next: true, verdict: PASS });
  });
});
