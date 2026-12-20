import { Address, Keypair, Transaction, TransactionBuilder, hash, xdr } from '@stellar/stellar-sdk';
import { TESTNET_PASSPHRASE } from '../src/config.js';

// Independently review this Testnet-only fee limit before any release.
export const SETUP_TX_FEE_CAP_STROOPS = 2_000_000n;
const MAX_TEXT = 32768;
const BAD = 'Fixed setup envelope refused';
function need(ok: unknown): asserts ok { if (!ok) throw new Error(BAD); }
const hex = (bytes: Uint8Array) => xdr.encodeBytes(bytes,'hex');

export function checkSetupEnvelope(t: Transaction, payer: string, next: string, now: number, expiry: number) {
  const time = t.timeBounds;
  need(t.source === payer && t.sequence === next && t.memo.type === 'none' &&
    t.ledgerBounds === undefined && t.minAccountSequence === undefined &&
    (t.minAccountSequenceAge ?? 0n) === 0n && (t.minAccountSequenceLedgerGap ?? 0) === 0 && !(t.extraSigners?.length) &&
    /^[1-9][0-9]*$/.test(t.fee) && BigInt(t.fee) <= SETUP_TX_FEE_CAP_STROOPS &&
    Number.isSafeInteger(now) && Number.isSafeInteger(expiry) && time &&
    Number(time.minTime) * 1000 <= now && Number(time.maxTime) * 1000 > now && Number(time.maxTime) * 1000 <= expiry);
  need(t.operations.length === 1);
  const op = t.operations[0];
  need(op.type === 'invokeHostFunction' && (op.source === undefined || op.source === payer));
  return op;
}

export function captureSetupEnvelope(raw: string, payer: string, next: string, now: number, expiry: number) {
  need(raw.length <= MAX_TEXT);
  const t = TransactionBuilder.fromXdr(raw,TESTNET_PASSPHRASE);
  need(t instanceof Transaction && t.toEnvelope().type === 'envelopeTypeTx' && t.toXdr() === raw);
  const op = checkSetupEnvelope(t,payer,next,now,expiry);
  need(t.signatures.length === 1 &&
    Keypair.fromPublicKey(payer).verify(t.hash(),t.signatures[0].signature.toBytes()));
  return { tx:t, op, publicHash:hex(t.hash()), expiryMs:Number(t.timeBounds?.maxTime) * 1000 };
}

// Task 20.4 commits to the Base64 transport text, not Stellar's transaction hash.
export async function setupEnvelopeDigest(raw: string): Promise<string> {
  need(raw.length > 0 && raw.length <= MAX_TEXT && /^[A-Za-z0-9+/]+={0,2}$/.test(raw) && btoa(atob(raw)) === raw);
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(raw))));
}

export function checkSetupBirth(
  op: ReturnType<typeof checkSetupEnvelope>, payer: string, account: string, wasm: string, originalArgs: string,
): void {
  need(op.func.type === 'hostFunctionTypeCreateContractV2' &&
    (op.auth ?? []).length <= 1 && (op.auth ?? []).every(e => e.credentials.type === 'sorobanCredentialsSourceAccount'));
  const create = op.func.createContractV2, preimage = create.contractIdPreimage;
  need(preimage.type === 'contractIdPreimageFromAddress' &&
    Address.fromScAddress(preimage.fromAddress.address).toString() === payer &&
    create.executable.type === 'contractExecutableWasm' && hex(create.executable.wasmHash.toBytes()) === wasm);
  const [owners, policies] = create.constructorArgs;
  need(create.constructorArgs.length === 2 && owners.type === 'scvVec' && owners.vec?.length === 1 &&
    policies.type === 'scvMap' && (policies.map?.length ?? 0) === 0 &&
    hex(hash(xdr.ScVal.scvVec(create.constructorArgs).toXdr())) === originalArgs);
  const extended = xdr.HashIdPreimage.envelopeTypeContractId(new xdr.HashIdPreimageContractId({
    networkId:hash(new TextEncoder().encode(TESTNET_PASSPHRASE)),contractIdPreimage:preimage,
  }));
  need(Address.contract(hash(extended.toXdr())).toString() === account);
}
