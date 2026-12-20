import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { createEd25519Signer } from '@x402/stellar';
import { ExactStellarScheme } from '@x402/stellar/exact/facilitator';
import { describe, expect, it } from 'vitest';
import { SPENDING_LIMIT_POLICY, XLM_SAC } from '@ppkya/verifier';
import { POLICY_EVENT_TOPIC, allowPolicyEvent, isPolicyEvent } from '../src/policy-event.js';
import { topicEvent, transferEvent } from './fixtures/events.js';

type Validate = (
  events: ReturnType<typeof transferEvent>[],
  from: string,
  to: string,
  amount: bigint,
  asset: string,
) => unknown;

const PAYER = StrKey.encodeContract(Buffer.alloc(32, 7));
const PAY_TO = Keypair.random().publicKey();
const OTHER_CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 9));
const AMOUNT = 1000000n;

function patchedValidate(): Validate {
  allowPolicyEvent();
  const scheme = new ExactStellarScheme([createEd25519Signer(Keypair.random().secret(), 'stellar:testnet')]);
  const target = scheme as unknown as { validateSimulationEvents: Validate };
  return target.validateSimulationEvents.bind(scheme);
}

describe('isPolicyEvent', () => {
  it('matches the pinned policy event topic', () => {
    expect(POLICY_EVENT_TOPIC).toBe('spending_limit_enforced');
    expect(isPolicyEvent(topicEvent(SPENDING_LIMIT_POLICY, POLICY_EVENT_TOPIC))).toBe(true);
  });
  it('does not match the topic from another contract', () => {
    expect(isPolicyEvent(topicEvent(OTHER_CONTRACT, POLICY_EVENT_TOPIC))).toBe(false);
  });
  it('does not match another topic from the policy', () => {
    expect(isPolicyEvent(topicEvent(SPENDING_LIMIT_POLICY, 'other_event'))).toBe(false);
  });
});

describe('allowPolicyEvent', () => {
  it('accepts a transfer plus the pinned policy event', () => {
    const validate = patchedValidate();
    const events = [
      transferEvent(XLM_SAC, PAYER, PAY_TO, AMOUNT),
      topicEvent(SPENDING_LIMIT_POLICY, POLICY_EVENT_TOPIC),
    ];
    expect(validate(events, PAYER, PAY_TO, AMOUNT, XLM_SAC)).toBeUndefined();
  });
  it('rejects the same topic from another contract', () => {
    const validate = patchedValidate();
    const events = [
      transferEvent(XLM_SAC, PAYER, PAY_TO, AMOUNT),
      topicEvent(OTHER_CONTRACT, POLICY_EVENT_TOPIC),
    ];
    expect(validate(events, PAYER, PAY_TO, AMOUNT, XLM_SAC)).toMatchObject({
      isValid: false,
      invalidReason: 'invalid_exact_stellar_payload_event_not_transfer',
    });
  });
  it('rejects any other non-transfer event', () => {
    const validate = patchedValidate();
    const events = [
      transferEvent(XLM_SAC, PAYER, PAY_TO, AMOUNT),
      topicEvent(SPENDING_LIMIT_POLICY, 'other_event'),
    ];
    expect(validate(events, PAYER, PAY_TO, AMOUNT, XLM_SAC)).toMatchObject({
      isValid: false,
      invalidReason: 'invalid_exact_stellar_payload_event_not_transfer',
    });
  });
  it('still checks the transfer itself', () => {
    const validate = patchedValidate();
    const events = [
      transferEvent(XLM_SAC, PAYER, PAY_TO, AMOUNT + 1n),
      topicEvent(SPENDING_LIMIT_POLICY, POLICY_EVENT_TOPIC),
    ];
    expect(validate(events, PAYER, PAY_TO, AMOUNT, XLM_SAC)).toMatchObject({
      isValid: false,
      invalidReason: 'invalid_exact_stellar_payload_event_wrong_amount',
    });
  });
  it('can be called twice without wrapping twice', () => {
    allowPolicyEvent();
    const first = (ExactStellarScheme.prototype as unknown as { validateSimulationEvents: Validate })
      .validateSimulationEvents;
    allowPolicyEvent();
    const second = (ExactStellarScheme.prototype as unknown as { validateSimulationEvents: Validate })
      .validateSimulationEvents;
    expect(second).toBe(first);
  });
});
