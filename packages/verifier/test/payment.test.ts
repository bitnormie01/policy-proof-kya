import { describe, expect, it } from 'vitest';
import {
  Account, Address, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder, nativeToScVal, xdr,
} from '@stellar/stellar-sdk';
import { decodePayment } from '../src/payment';
import { PaymentDecodeError } from '../src/errors';
import { ED25519_VERIFIER, READ_SOURCE_ACCOUNT, XLM_SAC } from '../src/constants';

const ACCOUNT = 'CC4MVWB4GU2M7HALDMBSIUEY5NDH6POS7AM7FUKPCMYFISTHLM7WJKKR';
const PAY_TO = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 3)).publicKey();
const agent = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 4));
const agentHex = Buffer.from(agent.rawPublicKey()).toString('hex');

function authPayload(ruleIds: number[]): xdr.ScVal {
  const signer = xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol('External'),
    new Address(ED25519_VERIFIER).toScVal(),
    xdr.ScVal.scvBytes(agent.rawPublicKey()),
  ]);
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('context_rule_ids'), val: xdr.ScVal.scvVec(ruleIds.map((id) => xdr.ScVal.scvU32(id))) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('signers'), val: xdr.ScVal.scvMap([new xdr.ScMapEntry({ key: signer, val: xdr.ScVal.scvBytes(Buffer.alloc(64)) })]) }),
  ]);
}

function header(from: string, fn = 'transfer', withAuth = true, copies = 1): string {
  const invoke = new xdr.InvokeContractArgs({
    contractAddress: new Address(XLM_SAC).toScAddress(),
    functionName: fn,
    args: [new Address(from).toScVal(), new Address(PAY_TO).toScVal(), nativeToScVal(1000000n, { type: 'i128' })],
  });
  const entry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(new xdr.SorobanAddressCredentials({
      address: new Address(from).toScAddress(), nonce: 7n, signatureExpirationLedger: 1000,
      signature: from.startsWith('C') ? authPayload([1]) : xdr.ScVal.scvVoid(),
    })),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(invoke), subInvocations: [],
    }),
  });
  const tx = new TransactionBuilder(new Account(READ_SOURCE_ACCOUNT, '0'), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.invokeHostFunction({ func: xdr.HostFunction.hostFunctionTypeInvokeContract(invoke), auth: withAuth ? Array<typeof entry>(copies).fill(entry) : [] }))
    .setTimeout(60)
    .build();
  const body = { x402Version: 2, accepted: { scheme: 'exact', network: 'stellar:testnet' }, payload: { transaction: tx.toXDR() } };
  return Buffer.from(JSON.stringify(body), 'utf8').toString('base64');
}

describe('decodePayment', () => {
  it('reads the account, keys and rule ids from a smart-account payment', () => {
    expect(decodePayment(header(ACCOUNT))).toEqual({
      account: ACCOUNT, asset: XLM_SAC, payTo: PAY_TO, amount: '1000000', agentKeys: [`ed25519:${agentHex}`], ruleIds: [1],
    });
  });
  it('returns a G-account payer with no keys and no rule ids', () => {
    const d = decodePayment(header(agent.publicKey()));
    expect(d.account).toBe(agent.publicKey());
    expect(d.agentKeys).toEqual([]);
    expect(d.ruleIds).toEqual([]);
  });
  it('throws PaymentDecodeError on junk', () => {
    expect(() => decodePayment('not-a-payment')).toThrow(PaymentDecodeError);
  });
  it('throws PaymentDecodeError on a call that is not transfer', () => {
    expect(() => decodePayment(header(ACCOUNT, 'approve'))).toThrow(PaymentDecodeError);
  });
  it('throws PaymentDecodeError when the paying account signed nothing', () => {
    expect(() => decodePayment(header(ACCOUNT, 'transfer', false))).toThrow(PaymentDecodeError);
  });
  it('refuses two auth entries for the paying account, which could name different rules', () => {
    expect(() => decodePayment(header(ACCOUNT, 'transfer', true, 2))).toThrow(/exactly one auth entry/);
  });
});
