// Encoding for the OpenZeppelin stellar-accounts v0.8.0 smart account: signers, context rules and
// the signatures its __check_auth expects. Pure functions, no network.
import { createPublicKey } from 'node:crypto';
import { Address, buildAuthorizationEntryPreimage, hash, xdr, type Keypair } from '@stellar/stellar-sdk';
import {
  ED25519_VERIFIER, LEDGERS_PER_DAY, NETWORK_PASSPHRASE, SPENDING_LIMIT_POLICY, WEBAUTHN_VERIFIER, XLM_SAC,
} from '@ppkya/verifier';

export interface Signer { verifier: string; keyData: Uint8Array }

const symbol = (s: string): xdr.ScVal => xdr.ScVal.scvSymbol(s);
const bytes = (b: Uint8Array): xdr.ScVal => xdr.ScVal.scvBytes(Buffer.from(b));
const u32 = (n: number): xdr.ScVal => xdr.ScVal.scvU32(n);
const address = (a: string): xdr.ScVal => new Address(a).toScVal();
const vec = (items: xdr.ScVal[]): xdr.ScVal => xdr.ScVal.scvVec(items);
const map = (entries: Array<[xdr.ScVal, xdr.ScVal]>): xdr.ScVal =>
  xdr.ScVal.scvMap(entries.map(([key, val]) => new xdr.ScMapEntry({ key, val })));

export function ed25519Signer(key: Keypair): Signer {
  return { verifier: ED25519_VERIFIER, keyData: Uint8Array.from(key.rawPublicKey()) };
}

/** The passkey signer's key data is the uncompressed P-256 point followed by the credential id. */
export function passkeySigner(spki: Uint8Array, credentialId: Uint8Array): Signer {
  const jwk = createPublicKey({ key: Buffer.from(spki), format: 'der', type: 'spki' }).export({ format: 'jwk' });
  if (jwk.crv !== 'P-256' || jwk.x === undefined || jwk.y === undefined) throw new Error('passkey is not a P-256 key');
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
  return { verifier: WEBAUTHN_VERIFIER, keyData: Uint8Array.from(Buffer.concat([point, Buffer.from(credentialId)])) };
}

export function signerScVal(signer: Signer): xdr.ScVal {
  return vec([symbol('External'), address(signer.verifier), bytes(signer.keyData)]);
}

/** Constructor arguments: one Default rule holding `signer`, with no policy. */
export function accountConstructorArgs(signer: Signer): xdr.ScVal[] {
  return [vec([signerScVal(signer)]), map([])];
}

/** add_context_rule arguments: let `signer` transfer one token only, up to `limitStroops` per rolling day. */
export function cappedRuleArgs(name: string, signer: Signer, limitStroops: bigint, asset: string = XLM_SAC): xdr.ScVal[] {
  const limit = map([
    [symbol('period_ledgers'), u32(LEDGERS_PER_DAY)],
    [symbol('spending_limit'), xdr.ScVal.scvI128(new xdr.Int128Parts({ hi: 0n, lo: limitStroops }))],
  ]);
  return [
    vec([symbol('CallContract'), address(asset)]),
    xdr.ScVal.scvString(name),
    xdr.ScVal.scvVoid(),
    vec([signerScVal(signer)]),
    map([[address(SPENDING_LIMIT_POLICY), limit]]),
  ];
}

function addressCredentials(entry: xdr.SorobanAuthorizationEntry): xdr.SorobanAddressCredentials {
  const c = entry.credentials;
  if (c.type === 'sorobanCredentialsAddress') return c.address;
  if (c.type === 'sorobanCredentialsAddressV2') return c.addressV2;
  throw new Error(`unexpected credential type ${c.type}`);
}

function rebuild(
  entry: xdr.SorobanAuthorizationEntry, next: xdr.SorobanAddressCredentials,
): xdr.SorobanAuthorizationEntry {
  const credentials = entry.credentials.type === 'sorobanCredentialsAddressV2'
    ? xdr.SorobanCredentials.sorobanCredentialsAddressV2(next)
    : xdr.SorobanCredentials.sorobanCredentialsAddress(next);
  return new xdr.SorobanAuthorizationEntry({ credentials, rootInvocation: entry.rootInvocation });
}

/** The same entry under a nonce of the signer's choosing. */
export function withNonce(entry: xdr.SorobanAuthorizationEntry, nonce: bigint): xdr.SorobanAuthorizationEntry {
  const current = addressCredentials(entry);
  return rebuild(entry, new xdr.SorobanAddressCredentials({
    address: current.address, nonce, signatureExpirationLedger: current.signatureExpirationLedger,
    signature: current.signature,
  }));
}

/** Address of the account this auth entry is for, or null when the transaction source authorises it. */
export function entryAddress(entry: xdr.SorobanAuthorizationEntry): string | null {
  if (entry.credentials.type === 'sorobanCredentialsSourceAccount') return null;
  return Address.fromScAddress(addressCredentials(entry).address).toString();
}

/** What a signer must sign: the digest binds the account, the invocation and the chosen rule ids. */
export function authDigest(
  account: string, entry: xdr.SorobanAuthorizationEntry, expiration: number, ruleIds: number[],
): Buffer {
  const payload = hash(buildAuthorizationEntryPreimage(entry, expiration, NETWORK_PASSPHRASE).toXdr());
  const preimage = map([
    [symbol('account'), address(account)],
    [symbol('context_rule_ids'), vec(ruleIds.map(u32))],
    [symbol('signature_payload'), bytes(payload)],
  ]);
  return Buffer.from(hash(preimage.toXdr()));
}

export function signedEntry(
  entry: xdr.SorobanAuthorizationEntry, expiration: number, ruleIds: number[], signer: Signer, signature: Uint8Array,
): xdr.SorobanAuthorizationEntry {
  const current = addressCredentials(entry);
  const next = new xdr.SorobanAddressCredentials({
    address: current.address,
    nonce: current.nonce,
    signatureExpirationLedger: expiration,
    signature: map([
      [symbol('context_rule_ids'), vec(ruleIds.map(u32))],
      [symbol('signers'), map([[signerScVal(signer), bytes(signature)]])],
    ]),
  });
  return rebuild(entry, next);
}

const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

function derInteger(der: Uint8Array, at: number): { value: bigint; next: number } {
  const length = der[at + 1];
  if (der[at] !== 0x02 || length === undefined || length === 0) throw new Error('bad DER signature');
  const body = der.subarray(at + 2, at + 2 + length);
  if (body.length !== length) throw new Error('bad DER signature');
  return { value: BigInt(`0x${Buffer.from(body).toString('hex')}`), next: at + 2 + length };
}

/** WebAuthn returns DER; the verifier contract wants 64 bytes r||s with s in the lower half. */
export function compactLowS(der: Uint8Array): Buffer {
  if (der[0] !== 0x30) throw new Error('bad DER signature');
  const r = derInteger(der, 2);
  const s = derInteger(der, r.next);
  const low = s.value > P256_ORDER / 2n ? P256_ORDER - s.value : s.value;
  const word = (n: bigint): Buffer => Buffer.from(n.toString(16).padStart(64, '0'), 'hex');
  return Buffer.concat([word(r.value), word(low)]);
}

export interface Assertion { authenticatorData: Uint8Array; clientDataJSON: Uint8Array; signature: Uint8Array }

export function passkeySignature(assertion: Assertion): Buffer {
  return Buffer.from(map([
    [symbol('authenticator_data'), bytes(assertion.authenticatorData)],
    [symbol('client_data'), bytes(assertion.clientDataJSON)],
    [symbol('signature'), bytes(compactLowS(assertion.signature))],
  ]).toXdr());
}

/** add_context_rule arguments for a rule with no limit at all. The demo uses it to show a seller refusing one. */
export function unlimitedRuleArgs(name: string, signer: Signer): xdr.ScVal[] {
  return [vec([symbol('Default')]), xdr.ScVal.scvString(name), xdr.ScVal.scvVoid(), vec([signerScVal(signer)]), map([])];
}
