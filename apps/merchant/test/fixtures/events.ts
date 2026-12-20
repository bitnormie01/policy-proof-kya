import { Address, StrKey, nativeToScVal, xdr } from '@stellar/stellar-sdk';

function contractEvent(contract: string, topics: xdr.ScVal[], data: xdr.ScVal): xdr.DiagnosticEvent {
  const event = new xdr.ContractEvent({
    ext: xdr.ExtensionPoint.v0(),
    contractId: new xdr.ContractId(StrKey.decodeContract(contract)),
    type: xdr.ContractEventType.contract,
    body: xdr.ContractEventBody.v0(new xdr.ContractEventV0({ topics, data })),
  });
  return new xdr.DiagnosticEvent({ inSuccessfulContractCall: true, event });
}

export function transferEvent(asset: string, from: string, to: string, amount: bigint): xdr.DiagnosticEvent {
  return contractEvent(
    asset,
    [
      xdr.ScVal.scvSymbol('transfer'),
      new Address(from).toScVal(),
      new Address(to).toScVal(),
      nativeToScVal('native', { type: 'string' }),
    ],
    nativeToScVal(amount, { type: 'i128' }),
  );
}

export function topicEvent(contract: string, topic: string): xdr.DiagnosticEvent {
  return contractEvent(contract, [xdr.ScVal.scvSymbol(topic), xdr.ScVal.scvU32(0)], xdr.ScVal.scvVoid());
}
