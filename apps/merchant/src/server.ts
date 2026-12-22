import express, { type Express, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { HTTPFacilitatorClient } from '@x402/core/server';
import { paymentMiddleware, x402ResourceServer } from '@x402/express';
import { ExactStellarScheme } from '@x402/stellar/exact/server';
import { NETWORK, XLM_SAC, type Verdict } from '@ppkya/verifier';
import { PRICE_STROOPS, type MerchantConfig } from './config.js';
import { createGate, defaultGateDeps, type GateDeps } from './gate.js';

export const PAID_PATH = '/paid';

export interface AppOverrides {
  gateDeps?: GateDeps;
  payment?: RequestHandler;
  log?: (line: string) => void;
}

export function createPayment(config: Pick<MerchantConfig, 'payTo' | 'facilitatorUrl' | 'asset'>): RequestHandler {
  const facilitatorClient = new HTTPFacilitatorClient({ url: config.facilitatorUrl });
  const resourceServer = new x402ResourceServer(facilitatorClient).register(NETWORK, new ExactStellarScheme());
  return paymentMiddleware(
    {
      [`GET ${PAID_PATH}`]: {
        accepts: {
          scheme: 'exact',
          network: NETWORK,
          payTo: config.payTo,
          price: { asset: config.asset ?? XLM_SAC, amount: PRICE_STROOPS },
        },
        description: 'Agent report',
        mimeType: 'application/json',
      },
    },
    resourceServer,
  );
}

function requestLogger(log: (line: string) => void): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    res.on('finish', () => {
      const reason = typeof res.locals.reason === 'string' ? res.locals.reason : '-';
      const payer = typeof res.locals.payer === 'string' ? res.locals.payer : '-';
      const verdict: Verdict | undefined = res.locals.verdict;
      // a pass that x402 then refused (facilitator rejected or failed): keep the verdict evidence
      const evidence = verdict?.ok === true && res.statusCode !== 200 ? ` evidence=${JSON.stringify(verdict.evidence)}` : '';
      log(`${req.method} ${req.path} ${res.statusCode} reason=${reason} payer=${payer}${evidence}`);
    });
    next();
  };
}

export function createApp(config: MerchantConfig, overrides: AppOverrides = {}): Express {
  const log = overrides.log ?? console.log;
  const gate = createGate(overrides.gateDeps ?? defaultGateDeps(config));
  const payment = overrides.payment ?? createPayment(config);

  const app = express();
  app.use(requestLogger(log));

  app.get('/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.get(PAID_PATH, gate, payment, (_req: Request, res: Response) => {
    const verdict: Verdict | undefined = res.locals.verdict;
    res.json({
      resource: { item: 'agent-report', servedAt: new Date().toISOString() },
      evidence: verdict === undefined ? null : verdict.evidence,
    });
  });

  return app;
}
