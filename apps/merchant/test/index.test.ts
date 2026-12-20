import { describe, expect, it } from 'vitest';
import * as merchant from '../src/index.js';

describe('@ppkya/merchant public surface', () => {
  it('exports the gate, the app, the facilitator and the config loaders', () => {
    expect(merchant.PAYMENT_HEADER).toBe('PAYMENT-SIGNATURE');
    expect(merchant.PAID_PATH).toBe('/paid');
    expect(merchant.POLICY_EVENT_TOPIC).toBe('spending_limit_enforced');
    expect(merchant.PRICE_STROOPS).toBe('1000000');
    for (const fn of [
      merchant.createGate,
      merchant.defaultGateDeps,
      merchant.createApp,
      merchant.createPayment,
      merchant.createFacilitator,
      merchant.allowPolicyEvent,
      merchant.isPolicyEvent,
      merchant.loadConfig,
      merchant.loadFacilitatorConfig,
    ]) {
      expect(typeof fn).toBe('function');
    }
  });
});
