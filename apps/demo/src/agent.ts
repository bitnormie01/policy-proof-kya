// The agent's side of x402: build an XLM transfer from its smart account and sign it with its own key.
import { Account, rpc, scValToNative, type Keypair, type xdr } from '@stellar/stellar-sdk';
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from '@x402/core/http';
import type { PaymentPayload, PaymentRequired } from '@x402/core/types';
import { READ_SOURCE_ACCOUNT } from '@ppkya/verifier';
import { buildTx, server, simulate, transferOperation } from './chain.js';
import { authDigest, ed25519Signer, entryAddress, signedEntry } from './smart-account.js';

export interface Agent { account: string; key: Keypair; ruleId: number }

// About four minutes of ledgers: inside the five-minute timeout the merchant advertises.
const SIGNATURE_LEDGERS = 50;

async function signedTransfer(agent: Agent, payTo: string, stroops: bigint): Promise<xdr.Operation> {
  const recorded = await simulate(transferOperation(agent.account, payTo, stroops));
  const expiration = (await server.getLatestLedger()).sequence + SIGNATURE_LEDGERS;
  const auth = (recorded.result?.auth ?? []).map((entry) => {
    if (entryAddress(entry) !== agent.account) return entry;
    const digest = authDigest(agent.account, entry, expiration, [agent.ruleId]);
    return signedEntry(entry, expiration, [agent.ruleId], ed25519Signer(agent.key), agent.key.sign(digest));
  });
  return transferOperation(agent.account, payTo, stroops, auth);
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
export async function signTransfer(agent: Agent, payTo: string, stroops: bigint): Promise<string> {
  const operation = await signedTransfer(agent, payTo, stroops);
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

export async function preparePayment(url: string, agent: Agent): Promise<{ header: string; payload: PaymentPayload }> {
  const terms = await paymentTerms(url);
  const accepted = terms.accepts[0];
  if (!accepted) throw new Error('merchant offered no way to pay');
  const transaction = await signTransfer(agent, accepted.payTo, BigInt(accepted.amount));
  const payload: PaymentPayload = {
    x402Version: 2, resource: terms.resource, accepted, payload: { transaction },
  };
  return { header: encodePaymentSignatureHeader(payload), payload };
}
