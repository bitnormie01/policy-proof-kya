import { Address, Networks, StrKey, Transaction, TransactionBuilder, scValToNative, xdr } from '@stellar/stellar-sdk';
import { ED25519_VERIFIER, WEBAUTHN_VERIFIER } from './constants';
import { PaymentDecodeError } from './errors';
import { signerFromScVal, signerKey } from './keys';
import type { DecodedPayment } from './types';

function fail(message: string): never {
  throw new PaymentDecodeError(message);
}

function readTransaction(header: string): Transaction {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
  } catch {
    return fail('payment header is not base64 JSON');
  }
  if (typeof parsed !== 'object' || parsed === null) return fail('payment is not an object');
  const payload = (parsed as { payload?: unknown }).payload;
  if (typeof payload !== 'object' || payload === null) return fail('payment has no payload');
  const txB64 = (payload as { transaction?: unknown }).transaction;
  if (typeof txB64 !== 'string') return fail('payment has no transaction');
  let tx: ReturnType<typeof TransactionBuilder.fromXDR>;
  try {
    tx = TransactionBuilder.fromXDR(txB64, Networks.TESTNET);
  } catch {
    return fail('transaction XDR does not parse');
  }
  if (!(tx instanceof Transaction)) return fail('fee bump transactions are not accepted');
  // The facilitator copies these into what it submits, so a buyer could use one to make collection fail later.
  const bounds = tx.ledgerBounds;
  if ((bounds !== undefined && (bounds.minLedger > 0 || bounds.maxLedger > 0)) || tx.minAccountSequence !== undefined
    || Number(tx.minAccountSequenceAge ?? 0) > 0 || (tx.minAccountSequenceLedgerGap ?? 0) > 0
    || (tx.extraSigners?.length ?? 0) > 0) {
    return fail('transaction preconditions are not accepted');
  }
  return tx;
}

/**
 * The key's identity, for the two verifiers this project knows. Any other kind of signer is code that may say
 * yes to the dry run and no at settlement.
 */
function dependableKey(val: xdr.ScVal): string {
  let signer: ReturnType<typeof signerFromScVal>;
  try {
    signer = signerFromScVal(val);
  } catch {
    return fail('auth payload holds an unreadable signer');
  }
  if (signer.kind !== 'External' || (signer.verifier !== ED25519_VERIFIER && signer.verifier !== WEBAUTHN_VERIFIER)) {
    return fail('signed with a delegated or unknown kind of key, which could refuse at collection');
  }
  return signerKey(signer);
}

function readAuthPayload(signature: xdr.ScVal): { agentKeys: string[]; ruleIds: number[] } {
  if (signature.type !== 'scvMap' || !signature.map) return fail('signature is not an auth payload map');
  let ruleIds: number[] | null = null;
  let agentKeys: string[] | null = null;
  for (const entry of signature.map) {
    if (entry.key.type !== 'scvSymbol') continue;
    const name = entry.key.sym.toString();
    if (name === 'context_rule_ids') {
      const native: unknown = scValToNative(entry.val);
      if (!Array.isArray(native) || !native.every((n) => typeof n === 'number')) return fail('context_rule_ids is not a u32 list');
      ruleIds = native as number[];
    } else if (name === 'signers') {
      if (entry.val.type !== 'scvMap' || !entry.val.map) return fail('signers is not a map');
      const keys = new Set<string>();
      for (const s of entry.val.map) keys.add(dependableKey(s.key));
      agentKeys = [...keys];
    }
  }
  if (ruleIds === null || agentKeys === null) return fail('auth payload lacks context_rule_ids or signers');
  return { agentKeys, ruleIds };
}

export function decodePayment(header: string): DecodedPayment {
  const tx = readTransaction(header);
  if (tx.operations.length !== 1) return fail('expected exactly one operation');
  const op = tx.operations[0];
  if (!op || op.type !== 'invokeHostFunction') return fail('expected an invokeHostFunction operation');
  // A source of its own would have to sign, and could simply not.
  if (op.source !== undefined) return fail('the operation may not name a source account');
  if (op.func.type !== 'hostFunctionTypeInvokeContract') return fail('expected a contract invocation');
  const call = op.func.invokeContract;
  if (call.functionName.toString() !== 'transfer' || call.args.length !== 3) return fail('expected transfer(from, to, amount)');
  const [fromVal, toVal, amountVal] = call.args as [xdr.ScVal, xdr.ScVal, xdr.ScVal];
  let account: string;
  let payTo: string;
  let amount: unknown;
  try {
    account = Address.fromScVal(fromVal).toString();
    payTo = Address.fromScVal(toVal).toString();
    amount = scValToNative(amountVal);
  } catch {
    return fail('transfer arguments do not decode');
  }
  if (typeof amount !== 'bigint') return fail('amount is not an i128');
  const asset = Address.fromScAddress(call.contractAddress).toString();
  const base = { account, asset, payTo, amount: amount.toString() };
  if (!StrKey.isValidContract(account)) return { ...base, agentKeys: [], ruleIds: [], nonce: null, expirationLedger: null };
  // Anything else that has to agree at settlement could expire or refuse in the meantime.
  if ((op.auth ?? []).length > 1) return fail('expected exactly one authorisation entry');
  const own = (op.auth ?? []).flatMap((entry) => {
    const creds = entry.credentials;
    if (creds.type === 'sorobanCredentialsSourceAccount') return [];
    const address =
      creds.type === 'sorobanCredentialsAddress' ? creds.address
        : creds.type === 'sorobanCredentialsAddressV2' ? creds.addressV2
          // A form of authorisation this code cannot read could be a second one for the payer.
          : fail('unsupported credential type');
    return Address.fromScAddress(address.address).toString() === account ? [address] : [];
  });
  const [first] = own;
  if (first === undefined) return fail('no auth entry signed by the paying account');
  return {
    ...base,
    ...readAuthPayload(first.signature),
    nonce: first.nonce.toString(),
    expirationLedger: first.signatureExpirationLedger,
  };
}
