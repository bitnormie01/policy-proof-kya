import { createHash, timingSafeEqual } from 'node:crypto';
import express, { type Express, type Request, type RequestHandler, type Response } from 'express';
import { x402Facilitator } from '@x402/core/facilitator';
import type { PaymentPayload, PaymentRequirements } from '@x402/core/types';
import { createEd25519Signer } from '@x402/stellar';
import { ExactStellarScheme } from '@x402/stellar/exact/facilitator';
import { NETWORK } from '@ppkya/verifier';
import type { FacilitatorConfig } from './config.js';
import { allowPolicyEvent } from './policy-event.js';

interface PaymentBody {
  paymentPayload: PaymentPayload;
  paymentRequirements: PaymentRequirements;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readPaymentBody(body: unknown): PaymentBody | null {
  if (!isRecord(body)) return null;
  const { paymentPayload, paymentRequirements } = body;
  if (!isRecord(paymentPayload) || !isRecord(paymentRequirements)) return null;
  return {
    paymentPayload: paymentPayload as unknown as PaymentPayload,
    paymentRequirements: paymentRequirements as unknown as PaymentRequirements,
  };
}

/** Compared as digests, so that the time taken says nothing about the token. */
function bearer(token: string): RequestHandler {
  const digest = (value: string): Buffer => createHash('sha256').update(value).digest();
  const expected = digest(`Bearer ${token}`);
  return (req, res, next) => {
    if (!timingSafeEqual(digest(req.get('authorization') ?? ''), expected)) {
      res.status(401).json({ error: 'missing or wrong facilitator token' });
      return;
    }
    next();
  };
}

export function createFacilitator(
  config: FacilitatorConfig,
  log: (line: string) => void = console.log,
): Express {
  allowPolicyEvent();
  const signer = createEd25519Signer(config.secretKey, NETWORK);
  const scheme = new ExactStellarScheme([signer], {
    ...(config.rpcUrl === undefined ? {} : { rpcConfig: { url: config.rpcUrl } }),
    maxTransactionFeeStroops: config.maxTransactionFeeStroops,
  });
  const facilitator = new x402Facilitator().register(NETWORK, scheme);

  const app = express();
  app.use(['/verify', '/settle'], bearer(config.authToken));
  app.use(express.json());

  app.post('/verify', async (req: Request, res: Response) => {
    const body = readPaymentBody(req.body);
    if (body === null) {
      res.status(400).json({ error: 'missing paymentPayload or paymentRequirements' });
      return;
    }
    try {
      const result = await facilitator.verify(body.paymentPayload, body.paymentRequirements);
      log(`facilitator verify valid=${String(result.isValid)} reason=${result.invalidReason ?? '-'}`);
      res.json(result);
    } catch (err) {
      log(`facilitator verify error=${err instanceof Error ? err.message : String(err)}`);
      res.status(500).json({ error: 'verify failed' });
    }
  });

  app.post('/settle', async (req: Request, res: Response) => {
    const body = readPaymentBody(req.body);
    if (body === null) {
      res.status(400).json({ error: 'missing paymentPayload or paymentRequirements' });
      return;
    }
    try {
      const result = await facilitator.settle(body.paymentPayload, body.paymentRequirements);
      log(`facilitator settle success=${String(result.success)} tx=${result.transaction || '-'}`);
      res.json(result);
    } catch (err) {
      log(`facilitator settle error=${err instanceof Error ? err.message : String(err)}`);
      res.status(500).json({ error: 'settle failed' });
    }
  });

  app.get('/supported', (_req: Request, res: Response) => {
    res.json(facilitator.getSupported());
  });

  app.get('/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  return app;
}
