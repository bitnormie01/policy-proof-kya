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

export interface GateDeps {
  decode: (header: string) => DecodedPayment;
  verify: (input: VerifyInput) => Promise<Verdict>;
}

export function defaultGateDeps(config: Pick<MerchantConfig, 'rpcUrl' | 'ceilingStroops'>): GateDeps {
  return {
    decode: decodePayment,
    verify: (input) =>
      verifyPayer(input, {
        ...(config.rpcUrl === undefined ? {} : { rpcUrl: config.rpcUrl }),
        ...(config.ceilingStroops === undefined ? {} : { ceilingStroops: config.ceilingStroops }),
      }),
  };
}

export function createGate(deps: GateDeps): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const header = req.get(PAYMENT_HEADER);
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
      res.status(403).json({ error: verdict.error, reason: verdict.reason, evidence: verdict.evidence });
      return;
    }
    res.locals.verdict = verdict;
    next();
  };
}
