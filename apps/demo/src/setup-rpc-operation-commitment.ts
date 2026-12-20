import { createHash } from 'node:crypto';
import { xdr } from '@stellar/stellar-sdk';

function refuse(): never {
  throw new Error('Unusable Soroban operation commitment');
}

function base64(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max &&
    value.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(value);
}

export type OfflineOperationCommitment = Readonly<{
  kind: 'offline/operation-commitment-only';
  returnType: xdr.ScVal['type'];
  operationEventCount: number;
}>;

// For a single Soroban operation with the pinned SDK and observed v4 layout only.
// Inputs must later come from the same independently retrieved, accepted RPC record;
// checking their internal commitment never establishes RPC origin, transaction identity,
// chain inclusion, ledger-entry changes, wallet state, or any user authorization.
export function checkOfflineOperationCommitment(
  resultWire: unknown, metaWire: unknown,
): OfflineOperationCommitment {
  try {
    if (!base64(resultWire, 4096) || !base64(metaWire, 65536)) refuse();
    const r = xdr.TransactionResult.fromXdr(resultWire, 'base64');
    const m = xdr.TransactionMeta.fromXdr(metaWire, 'base64');
    if (r.toXdr('base64') !== resultWire || m.toXdr('base64') !== metaWire) refuse();
    if (r.result.type !== 'txSuccess' || r.result.results.length !== 1) refuse();
    const [op] = r.result.results;
    if (op.type !== 'opInner' || op.tr.type !== 'invokeHostFunction') refuse();
    const outcome = op.tr.invokeHostFunctionResult;
    if (outcome.type !== 'invokeHostFunctionSuccess' || m.type !== 'v4' ||
        m.v4.operations.length !== 1) refuse();
    const returned = m.v4.sorobanMeta?.returnValue;
    if (returned == null) refuse();
    // Fee and diagnostic events use different metadata vectors. Don't guess at or
    // normalize an alternative event representation if the commitment disagrees.
    const events = m.v4.operations[0].events;
    const preimage = new xdr.InvokeHostFunctionSuccessPreImage({ returnValue: returned, events });
    if (createHash('sha256').update(preimage.toXdr()).digest('hex') !== outcome.success.toXdr('hex')) refuse();
    // Never expose raw effects, return bytes, events, authorizers or an authority token.
    return Object.freeze({
      kind: 'offline/operation-commitment-only',
      returnType: returned.type,
      operationEventCount: events.length,
    });
  } catch { return refuse(); }
}
