import { Address, StrKey, scValToNative, xdr } from '@stellar/stellar-sdk';
import { PAYMENT_STROOPS, TESTNET_PASSPHRASE, XLM_SAC } from './config.js';

export type UnsignedIntentScope = Readonly<{
  payer: string; payTo: string; tipLedger: number; maxExpirationLedger: number;
}>;
export type AuthorizationCallbackFacts = Readonly<{
  expirationLedger: number; networkPassphrase: string;
}>;
const fail = (): never => { throw new Error('Unsigned Testnet payment intent mismatch'); };
function need(ok: unknown): asserts ok { if (!ok) fail(); }
const u32 = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff;

// No keys, callbacks, port, or authority. A success is exact unsigned shape only.
// A future signing boundary must separately establish authentic setup and scope.
export function inspectUnsignedPayerIntent(
  encoded: unknown, scope: UnsignedIntentScope, facts: AuthorizationCallbackFacts,
): Readonly<{ kind:'offline/unsigned-auth-shape-only' }> {
  try {
    need(typeof encoded === 'string' && encoded.length > 0 && encoded.length <= 4096 &&
      encoded.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(encoded));
    need(StrKey.isValidContract(scope.payer) && scope.payer !== XLM_SAC &&
      StrKey.isValidEd25519PublicKey(scope.payTo) && u32(scope.tipLedger) && scope.tipLedger > 0 &&
      u32(scope.maxExpirationLedger) && u32(facts.expirationLedger) &&
      facts.expirationLedger > scope.tipLedger && facts.expirationLedger <= scope.maxExpirationLedger &&
      facts.networkPassphrase === TESTNET_PASSPHRASE);
    const entry = xdr.SorobanAuthorizationEntry.fromXdr(encoded,'base64');
    need(entry.toXdr('base64') === encoded);
    const { credentials, rootInvocation: root } = entry;
    const credentialsAddr = credentials.type === 'sorobanCredentialsAddress' ? credentials.address :
      credentials.type === 'sorobanCredentialsAddressV2' ? credentials.addressV2 : null;
    need(credentialsAddr && Address.fromScAddress(credentialsAddr.address).toString() === scope.payer &&
      credentialsAddr.signature.type === 'scvVoid' && credentialsAddr.signatureExpirationLedger === 0);
    need(root.subInvocations.length === 0 && root.function.type === 'sorobanAuthorizedFunctionTypeContractFn');
    const f = root.function.contractFn;
    need(Address.fromScAddress(f.contractAddress).toString() === XLM_SAC &&
      f.functionName.toString() === 'transfer' && f.args.length === 3);
    const [from,to,amount] = f.args;
    need(from.type === 'scvAddress' && to.type === 'scvAddress' && amount.type === 'scvI128');
    need(Address.fromScVal(from).toString() === scope.payer && Address.fromScVal(to).toString() === scope.payTo &&
      scValToNative(amount) === PAYMENT_STROOPS);
    return Object.freeze({kind:'offline/unsigned-auth-shape-only'});
  } catch { return fail(); }
}
