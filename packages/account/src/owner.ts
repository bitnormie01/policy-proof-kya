// What only the account owner can do, each approved by one passkey signature.
import { Address, scValToNative, xdr, type Keypair } from '@stellar/stellar-sdk';
import { ACCOUNT_WASM_HASH, SPENDING_LIMIT_POLICY } from '@ppkya/verifier';
import { deployAccount, i128, invokeOperation, server, simulate, submit, type Sent } from './chain.js';
import {
  accountConstructorArgs, authDigest, entryAddress, passkeySignature, signedEntry, type Assertion, type Signer,
} from './smart-account.js';

/** A new smart account administered by `owner` alone (rule 0). */
export function createAccount(deployer: Keypair, owner: Signer): Promise<{ contractId: string; hash: string }> {
  return deployAccount(deployer, ACCOUNT_WASM_HASH, accountConstructorArgs(owner));
}

const OWNER_RULE = [0];

export interface OwnerCall {
  contractId: string;
  method: string;
  args: xdr.ScVal[];
}

export interface Approval {
  /** What the passkey must sign. */
  challenge: Buffer;
  /** Submit the call with the passkey's answer. `deployer` pays the fee; it has no say in the account. */
  submit(assertion: Assertion): Promise<Sent>;
}

// Long enough for a person to answer the passkey prompt.
const APPROVAL_LEDGERS = 360;

export async function prepareOwnerCall(
  deployer: Keypair, account: string, owner: Signer, call: OwnerCall,
): Promise<Approval> {
  const operation = (auth?: xdr.SorobanAuthorizationEntry[]) =>
    invokeOperation(call.contractId, call.method, call.args, auth);
  const entries = (await simulate(operation())).result?.auth ?? [];
  const at = entries.findIndex((entry) => entryAddress(entry) === account);
  const entry = entries[at];
  if (!entry) throw new Error('the account did not ask for its own authorisation');
  const expiration = (await server.getLatestLedger()).sequence + APPROVAL_LEDGERS;
  return {
    challenge: authDigest(account, entry, expiration, OWNER_RULE),
    async submit(assertion) {
      const signed = signedEntry(entry, expiration, OWNER_RULE, owner, passkeySignature(assertion));
      return submit(deployer, operation(entries.map((other, i) => (i === at ? signed : other))));
    },
  };
}

export const addRuleCall = (account: string, args: xdr.ScVal[]): OwnerCall =>
  ({ contractId: account, method: 'add_context_rule', args });

export const revokeRuleCall = (account: string, ruleId: number): OwnerCall =>
  ({ contractId: account, method: 'remove_context_rule', args: [xdr.ScVal.scvU32(ruleId)] });

/** Change the daily cap of an existing capped rule. What it has already spent today still counts. */
export async function setCapCall(account: string, ruleId: number, limitStroops: bigint): Promise<OwnerCall> {
  const rule = (await simulate(invokeOperation(account, 'get_context_rule', [xdr.ScVal.scvU32(ruleId)]))).result;
  if (!rule) throw new Error(`rule ${ruleId} could not be read`);
  return {
    contractId: SPENDING_LIMIT_POLICY,
    method: 'set_spending_limit',
    args: [i128(limitStroops), rule.retval, new Address(account).toScVal()],
  };
}

export function ruleIdOf(sent: Sent): number {
  if (!sent.returnValue) throw new Error('add_context_rule returned nothing');
  return (scValToNative(sent.returnValue) as { id: number }).id;
}
