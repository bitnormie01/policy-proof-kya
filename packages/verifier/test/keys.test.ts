import { describe, expect, it } from 'vitest';
import { Address, Keypair, xdr } from '@stellar/stellar-sdk';
import { signerFromNative, signerFromScVal, signerKey } from '../src/keys';
import { ED25519_VERIFIER, WEBAUTHN_VERIFIER } from '../src/constants';

const OTHER_VERIFIER = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const kp = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 1));
const pk = Uint8Array.from(kp.rawPublicKey());
const pkHex = Buffer.from(pk).toString('hex');
const p256 = Uint8Array.from([0x04, ...new Array<number>(64).fill(2), 9, 9, 9]);
const p256Hex = Buffer.from(p256.subarray(0, 65)).toString('hex');

describe('signerKey', () => {
  it('maps an Ed25519 External signer to ed25519:<hex>', () => {
    expect(signerKey({ kind: 'External', verifier: ED25519_VERIFIER, keyData: pk })).toBe(`ed25519:${pkHex}`);
  });
  it('maps a WebAuthn External signer to p256:<first 65 bytes>', () => {
    expect(signerKey({ kind: 'External', verifier: WEBAUTHN_VERIFIER, keyData: p256 })).toBe(`p256:${p256Hex}`);
  });
  it('matches the same Ed25519 key behind another verifier', () => {
    expect(signerKey({ kind: 'External', verifier: OTHER_VERIFIER, keyData: pk })).toBe(`ed25519:${pkHex}`);
  });
  it('maps a Delegated G-address to the ed25519 key of that account', () => {
    expect(signerKey({ kind: 'Delegated', address: kp.publicKey() })).toBe(`ed25519:${pkHex}`);
  });
  it('maps a Delegated C-address to contract:<C…>', () => {
    expect(signerKey({ kind: 'Delegated', address: OTHER_VERIFIER })).toBe(`contract:${OTHER_VERIFIER}`);
  });
  it('maps unknown key data to unknown:<verifier>:<hex>', () => {
    const kd = Uint8Array.from([1, 2, 3]);
    expect(signerKey({ kind: 'External', verifier: OTHER_VERIFIER, keyData: kd })).toBe(`unknown:${OTHER_VERIFIER}:010203`);
  });
});

describe('signerFromScVal', () => {
  it('reads an External signer ScVal', () => {
    const val = xdr.ScVal.scvVec([
      xdr.ScVal.scvSymbol('External'),
      new Address(ED25519_VERIFIER).toScVal(),
      xdr.ScVal.scvBytes(Buffer.from(pk)),
    ]);
    const s = signerFromScVal(val);
    expect(s.kind).toBe('External');
    expect(signerKey(s)).toBe(`ed25519:${pkHex}`);
  });
  it('reads a Delegated signer ScVal', () => {
    const val = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Delegated'), new Address(kp.publicKey()).toScVal()]);
    expect(signerFromScVal(val)).toEqual({ kind: 'Delegated', address: kp.publicKey() });
  });
  it('throws on a non-signer ScVal', () => {
    expect(() => signerFromScVal(xdr.ScVal.scvU32(1))).toThrow();
  });
});

describe('signerFromNative', () => {
  it('reads the native forms that scValToNative returns', () => {
    expect(signerFromNative(['Delegated', OTHER_VERIFIER])).toEqual({ kind: 'Delegated', address: OTHER_VERIFIER });
    const s = signerFromNative(['External', WEBAUTHN_VERIFIER, p256]);
    expect(s).toEqual({ kind: 'External', verifier: WEBAUTHN_VERIFIER, keyData: p256 });
  });
  it('throws on anything else', () => {
    expect(() => signerFromNative({ tag: 'External' })).toThrow();
  });
});
