import type { NextFunction, Request, RequestHandler, Response } from 'express';
import {
  PaymentDecodeError,
  VerifierUnavailableError,
  decodePayment,
  verifyPayer,
  type DecodedPayment,
  type Verdict,
  type VerifyInput,
} from '@ppkya/verifier';
import type { MerchantConfig } from './config.js';

export const PAYMENT_HEADER = 'PAYMENT-SIGNATURE';
// @x402/express 2.34.0 also settles a payment sent in this older header, so the gate must read it too.
export const LEGACY_PAYMENT_HEADER = 'X-PAYMENT';

export interface GateDeps {
  decode: (header: string) => DecodedPayment;
  verify: (input: VerifyInput) => Promise<Verdict>;
}

export function defaultGateDeps(config: Pick<MerchantConfig, 'rpcUrl' | 'ceilingStroops' | 'asset'>): GateDeps {
  return {
    decode: decodePayment,
    verify: (input) =>
      verifyPayer(input, {
        ...(config.rpcUrl === undefined ? {} : { rpcUrl: config.rpcUrl }),
        ...(config.ceilingStroops === undefined ? {} : { ceilingStroops: config.ceilingStroops }),
        ...(config.asset === undefined ? {} : { asset: config.asset }),
      }),
  };
}

export function createGate(deps: GateDeps): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    // Same headers and precedence as the x402 Express adapter: the gate must see what will be settled.
    const header = req.get(PAYMENT_HEADER) || req.get(LEGACY_PAYMENT_HEADER);
    if (header === undefined || header === '') {
      next();
      return;
    }
    let payment: DecodedPayment;
    try {
      payment = deps.decode(header);
    } catch (err) {
      if (err instanceof PaymentDecodeError) {
        res.locals.reason = 'bad_payment';
        res.status(400).json({ error: 'bad payment' });
        return;
      }
      next(err);
      return;
    }
    res.locals.payer = payment.account;
    let verdict: Verdict;
    try {
      verdict = await deps.verify({
        account: payment.account,
        agentKeys: payment.agentKeys,
        ruleIds: payment.ruleIds,
      });
    } catch (err) {
      if (err instanceof VerifierUnavailableError) {
        res.locals.reason = 'verifier_unavailable';
        res.status(503).json({ error: 'verifier unavailable' });
        return;
      }
      next(err);
      return;
    }
    if (!verdict.ok) {
      res.locals.reason = verdict.reason;
      res.status(403).json({
        error: verdict.error, reason: verdict.reason, detail: verdict.detail, evidence: verdict.evidence,
      });
      return;
    }
    res.locals.verdict = verdict;
    next();
  };
}
