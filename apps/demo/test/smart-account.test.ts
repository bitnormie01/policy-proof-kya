import { generateKeyPairSync, sign } from 'node:crypto';
import { Account, Address, Keypair, TransactionBuilder, scValToNative, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import {
  NETWORK_PASSPHRASE, READ_SOURCE_ACCOUNT, WEBAUTHN_VERIFIER, XLM_SAC, decodePayment, signerKey,
} from '@ppkya/verifier';
import { signerFromScVal } from '../../../packages/verifier/src/keys';
import { transferOperation } from '../src/chain';
import {
  authDigest, cappedRuleArgs, compactLowS, ed25519Signer, entryAddress, passkeySigner, signedEntry, signerScVal,
} from '../src/smart-account';

const ACCOUNT = 'CC4MVWB4GU2M7HALDMBSIUEY5NDH6POS7AM7FUKPCMYFISTHLM7WJKKR';
const agent = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 8));
const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

function transferEntry(): xdr.SorobanAuthorizationEntry {
  const invocation = new xdr.InvokeContractArgs({
    contractAddress: new Address(XLM_SAC).toScAddress(), functionName: 'transfer', args: [],
  });
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(new xdr.SorobanAddressCredentials({
      address: new Address(ACCOUNT).toScAddress(), nonce: 7n, signatureExpirationLedger: 0, signature: xdr.ScVal.scvVoid(),
    })),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(invocation), subInvocations: [],
    }),
  });
}

describe('smart account encoding', () => {
  it('writes a payment the verifier reads back with the same agent key and rule id', () => {
    const entry = signedEntry(transferEntry(), 100, [1], ed25519Signer(agent), agent.sign(Buffer.alloc(32)));
    const tx = new TransactionBuilder(new Account(READ_SOURCE_ACCOUNT, '0'), { fee: '100', networkPassphrase: NETWORK_PASSPHRASE })
      .addOperation(transferOperation(ACCOUNT, agent.publicKey(), 1_000_000n, [entry]))
      .setTimeout(30)
      .build();
    const header = Buffer.from(JSON.stringify({ x402Version: 2, payload: { transaction: tx.toXdr() } })).toString('base64');
    expect(entryAddress(entry)).toBe(ACCOUNT);
    expect(decodePayment(header)).toMatchObject({
      account: ACCOUNT, asset: XLM_SAC, amount: '1000000', ruleIds: [1],
      agentKeys: [signerKey({ kind: 'Delegated', address: agent.publicKey() })],
    });
  });

  it('binds the digest to the chosen rule ids', () => {
    const entry = transferEntry();
    expect(authDigest(ACCOUNT, entry, 100, [0]).equals(authDigest(ACCOUNT, entry, 100, [1]))).toBe(false);
  });

  it('encodes a passkey as the P-256 point followed by the credential id', () => {
    const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const signer = passkeySigner(publicKey.export({ format: 'der', type: 'spki' }), Buffer.from('credential'));
    expect(signer.verifier).toBe(WEBAUTHN_VERIFIER);
    expect(signer.keyData[0]).toBe(4);
    expect(Buffer.from(signer.keyData.subarray(65)).toString()).toBe('credential');
    expect(signerFromScVal(signerScVal(signer))).toMatchObject({ kind: 'External', verifier: WEBAUTHN_VERIFIER });
  });

  it('turns a DER signature into 64 bytes with a low s', () => {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    for (let i = 0; i < 16; i++) {
      const compact = compactLowS(sign('sha256', Buffer.from(`message ${i}`), privateKey));
      expect(compact).toHaveLength(64);
      expect(BigInt(`0x${compact.subarray(32).toString('hex')}`) <= P256_ORDER / 2n).toBe(true);
    }
    expect(() => compactLowS(Buffer.from([1, 2, 3]))).toThrow('bad DER');
  });

  it('scopes the agent rule to XLM with a one-day spending limit', () => {
    const [context, name, expiry, signers, policies] = cappedRuleArgs('agent-capped', ed25519Signer(agent), 50_000_000n);
    expect(scValToNative(context as xdr.ScVal)).toEqual(['CallContract', XLM_SAC]);
    expect(scValToNative(name as xdr.ScVal)).toBe('agent-capped');
    expect((expiry as xdr.ScVal).type).toBe('scvVoid');
    expect(scValToNative(signers as xdr.ScVal)).toHaveLength(1);
    expect(Object.values(scValToNative(policies as xdr.ScVal) as object)).toEqual([
      { period_ledgers: 17280, spending_limit: 50_000_000n },
    ]);
  });
});
