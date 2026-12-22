// The agent's side of x402: build a transfer from its smart account and sign it with its own key.
import { Account, Address, rpc, scValToNative, xdr, type Keypair } from '@stellar/stellar-sdk';
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from '@x402/core/http';
import type { PaymentPayload, PaymentRequired } from '@x402/core/types';
import { READ_SOURCE_ACCOUNT, XLM_SAC } from '@ppkya/verifier';
import { buildTx, i128, invokeOperation, server, simulate } from './chain.js';
import { authDigest, ed25519Signer, entryAddress, signedEntry, withNonce } from './smart-account.js';

export interface Agent { account: string; key: Keypair; ruleId: number }

// About four minutes of ledgers: inside the five-minute timeout the merchant advertises.
export const SIGNATURE_LEDGERS = 50;

export interface TransferTerms {
  payTo: string;
  stroops: bigint;
  /** Token contract; XLM when unset. */
  asset?: string;
  /** Ledgers the signature stays valid for. */
  lifetime?: number;
  /**
   * The chain accepts one authorisation per account and nonce, so authorisations that share a nonce replace
   * each other: whoever holds several can submit only one. Random (from simulation) when unset.
   */
  nonce?: bigint;
}

/**
 * Any call the account itself must approve, signed by one of its keys under one of its rules. `like` is only
 * needed when the signature should live longer or carry a chosen nonce.
 */
export async function signedCall(
  agent: Agent, contractId: string, method: string, args: xdr.ScVal[],
  like: Pick<TransferTerms, 'lifetime' | 'nonce'> = {},
): Promise<xdr.Operation> {
  const recorded = await simulate(invokeOperation(contractId, method, args));
  const expiration = (await server.getLatestLedger()).sequence + (like.lifetime ?? SIGNATURE_LEDGERS);
  const auth = (recorded.result?.auth ?? []).map((recordedEntry) => {
    if (entryAddress(recordedEntry) !== agent.account) return recordedEntry;
    const entry = like.nonce === undefined ? recordedEntry : withNonce(recordedEntry, like.nonce);
    const digest = authDigest(agent.account, entry, expiration, [agent.ruleId]);
    return signedEntry(entry, expiration, [agent.ruleId], ed25519Signer(agent.key), agent.key.sign(digest));
  });
  return invokeOperation(contractId, method, args, auth);
}

// A rejected __check_auth only says "InvalidAction"; the contract's own error code is in the diagnostics.
function contractError(events: xdr.DiagnosticEvent[]): string {
  for (const { event } of events) {
    for (const topic of event.body.v0.topics) {
      if (topic.type !== 'scvError') continue;
      const error = scValToNative(topic) as { type?: string; code?: number };
      if (error.type === 'contract') return ` Error(Contract, #${error.code})`;
    }
  }
  return '';
}

/** The signed transaction XDR. Simulating it runs the account's on-chain rules, so an over-cap transfer throws. */
export async function signTransfer(agent: Agent, terms: TransferTerms): Promise<string> {
  const args = [new Address(agent.account).toScVal(), new Address(terms.payTo).toScVal(), i128(terms.stroops)];
  const operation = await signedCall(agent, terms.asset ?? XLM_SAC, 'transfer', args, terms);
  const tx = buildTx(new Account(READ_SOURCE_ACCOUNT, '0'), operation);
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${sim.error}${contractError(sim.events ?? [])}`);
  return rpc.assembleTransaction(tx, sim).build().toXdr();
}

export async function paymentTerms(url: string): Promise<PaymentRequired> {
  const res = await fetch(url);
  const header = res.headers.get('PAYMENT-REQUIRED');
  if (res.status !== 402 || header === null) throw new Error(`expected 402 from ${url}, got ${res.status}`);
  return decodePaymentRequiredHeader(header);
}

/** A one-off x402 payment for the resource at `url`. */
export async function preparePayment(url: string, agent: Agent): Promise<{ header: string; payload: PaymentPayload }> {
  const terms = await paymentTerms(url);
  const accepted = terms.accepts[0];
  if (!accepted) throw new Error('merchant offered no way to pay');
  const transaction = await signTransfer(agent, {
    payTo: accepted.payTo, stroops: BigInt(accepted.amount), asset: accepted.asset,
  });
  const payload: PaymentPayload = {
    x402Version: 2, resource: terms.resource, accepted, payload: { transaction },
  };
  return { header: encodePaymentSignatureHeader(payload), payload };
}
