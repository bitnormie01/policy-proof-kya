import { Address, StrKey, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { PAYMENT_STROOPS, TESTNET_PASSPHRASE, XLM_SAC } from '../src/config.js';
import { inspectUnsignedPayerIntent } from '../src/unsigned-payer-intent.js';

const C = (n: number) => StrKey.encodeContract(new Uint8Array(32).fill(n));
const G = (n: number) => StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(n));
const scope = {payer:C(7),payTo:G(11),tipLedger:501,maxExpirationLedger:530};
const callback = {expirationLedger:515,networkPassphrase:TESTNET_PASSPHRASE};
type Options = { kind?:'legacy'|'v2'|'source'; fee?:string; initialExp?:number; signature?:xdr.ScVal;
  asset?:string; from?:string; to?:string; sum?:bigint; method?:string; nested?:boolean; extra?:boolean };
function packet(opts: Options = {}): string {
  const {kind='legacy',fee=scope.payer,initialExp=0,signature=xdr.ScVal.scvVoid(),asset=XLM_SAC,
    from=scope.payer,to=scope.payTo,sum=PAYMENT_STROOPS,method='transfer',nested=false,extra=false} = opts;
  const arg = (a: string) => Address.fromString(a).toScVal();
  const args = [arg(from),arg(to),nativeToScVal(sum,{type:'i128'})];
  if (extra) args.push(xdr.ScVal.scvVoid());
  const fn = xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({
    contractAddress:Address.fromString(asset).toScAddress(),functionName:method,args,
  }));
  const root = new xdr.SorobanAuthorizedInvocation({function:fn,subInvocations:[]});
  const access = new xdr.SorobanAddressCredentials({address:Address.fromString(fee).toScAddress(),nonce:14n,
    signatureExpirationLedger:initialExp,signature});
  const credentials = kind === 'source' ? xdr.SorobanCredentials.sorobanCredentialsSourceAccount() :
    kind === 'v2' ? xdr.SorobanCredentials.sorobanCredentialsAddressV2(access) :
      xdr.SorobanCredentials.sorobanCredentialsAddress(access);
  return new xdr.SorobanAuthorizationEntry({credentials,rootInvocation:nested ?
    new xdr.SorobanAuthorizedInvocation({function:fn,subInvocations:[root]}) : root}).toXdr('base64');
}

describe('offline unsigned payment shape guard', () => {
  it.each(['legacy','v2'] as const)('accepts exact unsigned %s as non-authorizing shape only',(kind) => {
    const checked = inspectUnsignedPayerIntent(packet({kind}),scope,callback);
    expect(checked).toEqual({kind:'offline/unsigned-auth-shape-only'});
    expect(Object.isFrozen(checked)).toBe(true);
  });
  const mismatches: Options[] = [{fee:C(99)},{from:C(99)},{to:G(98)},{sum:999999n},{asset:C(3)},{method:'approve'},
    {nested:true},{extra:true},{initialExp:530},{signature:xdr.ScVal.scvBool(true)},{kind:'source'}];
  it.each(mismatches.map((bad, n) => ({bad, n})))('refuses mismatched or preauthorized entry $n',({bad}) => {
    expect(() => inspectUnsignedPayerIntent(packet(bad),scope,callback)).toThrow('Unsigned Testnet payment intent mismatch');
  });
  it.each([{expirationLedger:501},{expirationLedger:531},{expirationLedger:Infinity},
    {networkPassphrase:'Public Global Stellar Network ; September 2015'}])('refuses out-of-scope callback facts %j',(bad) => {
    expect(() => inspectUnsignedPayerIntent(packet(),scope,{...callback,...bad})).toThrow();
  });
  it('rejects a noncanonical or oversized encoding',() => {
    for (const wire of [packet()+'\n','A'.repeat(4100),null]) {
      expect(() => inspectUnsignedPayerIntent(wire,scope,callback)).toThrow();
    }
  });
});
