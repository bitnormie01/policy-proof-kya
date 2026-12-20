import { Address, xdr } from '@stellar/stellar-sdk';
import { ExactStellarScheme } from '@x402/stellar/exact/facilitator';
import { SPENDING_LIMIT_POLICY } from '@ppkya/verifier';

export const POLICY_EVENT_TOPIC = 'spending_limit_enforced';

type ValidateSimulationEvents = (
  events: xdr.DiagnosticEvent[],
  fromAddress: string,
  toAddress: string,
  expectedAmount: bigint,
  expectedAsset: string,
) => unknown;

interface PatchableScheme {
  validateSimulationEvents: ValidateSimulationEvents;
}

let installed = false;

export function isPolicyEvent(diagnostic: xdr.DiagnosticEvent): boolean {
  const event = diagnostic.event;
  if (event.type.name !== 'contract' || event.contractId === null) return false;
  const contract = Address.fromScAddress(xdr.ScAddress.scAddressTypeContract(event.contractId)).toString();
  if (contract !== SPENDING_LIMIT_POLICY) return false;
  const first = event.body.v0.topics[0];
  return first !== undefined && first.type === 'scvSymbol' && first.sym.toString() === POLICY_EVENT_TOPIC;
}

export function allowPolicyEvent(): void {
  if (installed) return;
  const proto = ExactStellarScheme.prototype as unknown as PatchableScheme;
  const original = proto.validateSimulationEvents;
  if (typeof original !== 'function') {
    throw new Error('@x402/stellar has no validateSimulationEvents; check the pinned version 2.34.0');
  }
  proto.validateSimulationEvents = function patched(
    this: unknown,
    events: xdr.DiagnosticEvent[],
    fromAddress: string,
    toAddress: string,
    expectedAmount: bigint,
    expectedAsset: string,
  ): unknown {
    const kept = events.filter((event) => !isPolicyEvent(event));
    return original.call(this, kept, fromAddress, toAddress, expectedAmount, expectedAsset);
  };
  installed = true;
}
