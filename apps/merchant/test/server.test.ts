import type { NextFunction, Request, Response } from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import type { MerchantConfig } from '../src/config.js';
import { PAYMENT_HEADER } from '../src/gate.js';
import { PAID_PATH, createApp, createPayment } from '../src/server.js';
import { listen, type Running } from './fixtures/listen.js';
import { EVIDENCE, PASS, PAYMENT, refusal } from './fixtures/verdicts.js';

const CONFIG: MerchantConfig = {
  port: 0,
  payTo: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
  facilitatorUrl: 'http://127.0.0.1:9',
  rpcUrl: undefined,
  ceilingStroops: undefined,
};

const stubPayment = (_req: Request, _res: Response, next: NextFunction): void => {
  next();
};

let running: Running | undefined;

afterEach(async () => {
  await running?.close();
  running = undefined;
});

describe('createApp', () => {
  it('serves /health without payment', async () => {
    const lines: string[] = [];
    running = await listen(createApp(CONFIG, { payment: stubPayment, log: (l) => lines.push(l) }));
    const res = await fetch(`${running.url}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('serves the resource and the evidence after a pass', async () => {
    running = await listen(
      createApp(CONFIG, {
        gateDeps: { decode: () => PAYMENT, verify: async () => PASS },
        payment: stubPayment,
        log: () => undefined,
      }),
    );
    const res = await fetch(`${running.url}${PAID_PATH}`, { headers: { [PAYMENT_HEADER]: 'x' } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { resource: { item: string; servedAt: string }; evidence: unknown };
    expect(body.resource.item).toBe('agent-report');
    expect(Number.isNaN(Date.parse(body.resource.servedAt))).toBe(false);
    expect(body.evidence).toEqual(EVIDENCE);
  });

  it('logs one line per request with the status, reason and payer', async () => {
    const lines: string[] = [];
    running = await listen(
      createApp(CONFIG, {
        gateDeps: { decode: () => PAYMENT, verify: async () => refusal('unbounded_agent', '403: unbounded agent') },
        payment: stubPayment,
        log: (l) => lines.push(l),
      }),
    );
    const res = await fetch(`${running.url}${PAID_PATH}`, { headers: { [PAYMENT_HEADER]: 'secret-looking-value' } });
    expect(res.status).toBe(403);
    await new Promise((r) => setTimeout(r, 20));
    expect(lines).toEqual([`GET ${PAID_PATH} 403 reason=unbounded_agent payer=${PAYMENT.account}`]);
    expect(lines.join('\n')).not.toContain('secret-looking-value');
  });

  it('logs the verdict evidence when x402 refuses after a pass', async () => {
    const lines: string[] = [];
    const facilitatorRefuses = (_req: Request, res: Response): void => {
      res.status(402).json({ error: 'payment rejected' });
    };
    running = await listen(
      createApp(CONFIG, {
        gateDeps: { decode: () => PAYMENT, verify: async () => PASS },
        payment: facilitatorRefuses,
        log: (l) => lines.push(l),
      }),
    );
    const res = await fetch(`${running.url}${PAID_PATH}`, { headers: { [PAYMENT_HEADER]: 'x' } });
    expect(res.status).toBe(402);
    await new Promise((r) => setTimeout(r, 20));
    expect(lines).toEqual([`GET ${PAID_PATH} 402 reason=- payer=${PAYMENT.account} evidence=${JSON.stringify(EVIDENCE)}`]);
  });

  it('builds the x402 payment middleware without contacting the facilitator', () => {
    expect(typeof createPayment(CONFIG)).toBe('function');
  });
});
