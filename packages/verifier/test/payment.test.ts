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

function authPayload(ruleIds: number[], delegated = false): xdr.ScVal {
  const signer = xdr.ScVal.scvVec(delegated ? [xdr.ScVal.scvSymbol('Delegated'), new Address(agent.publicKey()).toScVal()] : [
    xdr.ScVal.scvSymbol('External'),
    new Address(ED25519_VERIFIER).toScVal(),
    xdr.ScVal.scvBytes(agent.rawPublicKey()),
  ]);
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('context_rule_ids'), val: xdr.ScVal.scvVec(ruleIds.map((id) => xdr.ScVal.scvU32(id))) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('signers'), val: xdr.ScVal.scvMap([new xdr.ScMapEntry({ key: signer, val: xdr.ScVal.scvBytes(Buffer.alloc(64)) })]) }),
  ]);
}

interface Extra {
  delegated?: boolean;
  source?: string;
  precondition?: (builder: TransactionBuilder) => TransactionBuilder;
}

function header(from: string, fn = 'transfer', withAuth = true, copies = 1, extra: Extra = {}): string {
  const invoke = new xdr.InvokeContractArgs({
    contractAddress: new Address(XLM_SAC).toScAddress(),
    functionName: fn,
    args: [new Address(from).toScVal(), new Address(PAY_TO).toScVal(), nativeToScVal(1000000n, { type: 'i128' })],
  });
  const entry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(new xdr.SorobanAddressCredentials({
      address: new Address(from).toScAddress(), nonce: 7n, signatureExpirationLedger: 1000,
      signature: from.startsWith('C') ? authPayload([1], extra.delegated) : xdr.ScVal.scvVoid(),
    })),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(invoke), subInvocations: [],
    }),
  });
  const builder = new TransactionBuilder(new Account(READ_SOURCE_ACCOUNT, '0'), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.invokeHostFunction({
      func: xdr.HostFunction.hostFunctionTypeInvokeContract(invoke),
      auth: withAuth ? Array<typeof entry>(copies).fill(entry) : [],
      ...(extra.source === undefined ? {} : { source: extra.source }),
    }))
    .setTimeout(60);
  const tx = (extra.precondition?.(builder) ?? builder).build();
  const body = { x402Version: 2, accepted: { scheme: 'exact', network: 'stellar:testnet' }, payload: { transaction: tx.toXDR() } };
  return Buffer.from(JSON.stringify(body), 'utf8').toString('base64');
}

describe('decodePayment', () => {
  it('reads the account, keys and rule ids from a smart-account payment', () => {
    expect(decodePayment(header(ACCOUNT))).toEqual({
      account: ACCOUNT, asset: XLM_SAC, payTo: PAY_TO, amount: '1000000', agentKeys: [`ed25519:${agentHex}`], ruleIds: [1],
      nonce: '7', expirationLedger: 1000,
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
    expect(() => decodePayment(header(ACCOUNT, 'transfer', true, 2))).toThrow(/exactly one authorisation entry/);
  });
  // Each of these passes a dry run and can make the settlement fail afterwards.
  it.each([
    ['a ledger bound', { precondition: (b: TransactionBuilder) => b.setLedgerbounds(0, 1000) }],
    ['a sequence condition', { precondition: (b: TransactionBuilder) => b.setMinAccountSequence('99') }],
    ['an extra signer', { precondition: (b: TransactionBuilder) => b.setExtraSigners([PAY_TO]) }],
    ['a source of its own', { source: PAY_TO }],
    ['a delegated signer', { delegated: true }],
  ] satisfies Array<[string, Extra]>)('refuses a payment with %s', (_name, extra: Extra) => {
    expect(() => decodePayment(header(ACCOUNT, 'transfer', true, 1, extra))).toThrow(PaymentDecodeError);
  });
});
