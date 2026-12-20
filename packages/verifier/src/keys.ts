import { Address, StrKey, xdr } from '@stellar/stellar-sdk';
import type { SignerRef } from './types';

const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

export function signerKey(signer: SignerRef): string {
  if (signer.kind === 'Delegated') {
    if (StrKey.isValidEd25519PublicKey(signer.address)) {
      return `ed25519:${hex(StrKey.decodeEd25519PublicKey(signer.address))}`;
    }
    return `contract:${signer.address}`;
  }
  const kd = signer.keyData;
  if (kd.length === 32) return `ed25519:${hex(kd)}`;
  if (kd.length >= 65 && kd[0] === 0x04) return `p256:${hex(kd.subarray(0, 65))}`;
  return `unknown:${signer.verifier}:${hex(kd)}`;
}

export function signerFromScVal(val: xdr.ScVal): SignerRef {
  if (val.type !== 'scvVec' || !val.vec || val.vec.length < 2) throw new Error('signer is not a vec');
  const tag = val.vec[0];
  if (!tag || tag.type !== 'scvSymbol') throw new Error('signer tag is not a symbol');
  const kind = tag.sym.toString();
  const addressVal = val.vec[1];
  if (!addressVal) throw new Error('signer has no address');
  const address = Address.fromScVal(addressVal).toString();
  if (kind === 'Delegated') return { kind: 'Delegated', address };
  const keyVal = val.vec[2];
  if (kind === 'External' && keyVal && keyVal.type === 'scvBytes') {
    return { kind: 'External', verifier: address, keyData: Uint8Array.from(keyVal.bytes.value) };
  }
  throw new Error(`unknown signer form ${kind}`);
}

export function signerFromNative(value: unknown): SignerRef {
  if (!Array.isArray(value)) throw new Error('signer is not an array');
  const [kind, address, keyData] = value as [unknown, unknown, unknown];
  if (kind === 'Delegated' && typeof address === 'string') return { kind: 'Delegated', address };
  if (kind === 'External' && typeof address === 'string' && keyData instanceof Uint8Array) {
    return { kind: 'External', verifier: address, keyData: Uint8Array.from(keyData) };
  }
  throw new Error('unknown signer form');
}
