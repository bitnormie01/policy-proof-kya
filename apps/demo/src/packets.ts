import { StrKey } from '@stellar/stellar-sdk';
import { NETWORK, PACKET_MAX_BYTES, PAIR_WINDOW_MS } from './config.js';

export type PublicProposal = Readonly<{
  version: 1;
  network: typeof NETWORK;
  runId: string;
  issuedAtMs: number;
  expiresAtMs: number;
  payTo: string;
  cappedAgent: string;
  aboveCeilingAgent: string;
}>;

export type AccountReceipt = Readonly<{
  account: string;
  deployTx: string;
  adminTx: string;
}>;

export type PublicSetupReceipt = Readonly<{
  version: 1;
  network: typeof NETWORK;
  runId: string;
  proposalSha256: string;
  capped: AccountReceipt;
  aboveCeiling: AccountReceipt;
}>;

const RUN_ID = /^[0-9a-f]{32}$/;
const SHA256 = /^[0-9a-f]{64}$/;

function reject(): never {
  throw new Error('Invalid or expired public demo packet');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function decode(text: string): unknown {
  if (text.length > PACKET_MAX_BYTES || new TextEncoder().encode(text).byteLength > PACKET_MAX_BYTES) reject();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return reject();
  }
}

function textField(value: unknown, check: (value: string) => boolean): string {
  return typeof value === 'string' && check(value) ? value : reject();
}

function millis(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : reject();
}

function fresh(proposal: PublicProposal, nowMs: number): void {
  const now = millis(nowMs);
  if (proposal.issuedAtMs > now || proposal.expiresAtMs <= now ||
      proposal.expiresAtMs <= proposal.issuedAtMs ||
      proposal.expiresAtMs - proposal.issuedAtMs > PAIR_WINDOW_MS) reject();
}

export function proposalText(proposal: PublicProposal): string {
  const { version, network, runId, issuedAtMs, expiresAtMs, payTo, cappedAgent, aboveCeilingAgent } = proposal;
  return JSON.stringify({ version, network, runId, issuedAtMs, expiresAtMs, payTo, cappedAgent, aboveCeilingAgent });
}

// Accept exact canonical UTF-8 JSON only: no duplicate/unknown fields or mutable field ordering.
export function readProposal(text: string, nowMs: number): PublicProposal {
  const v = decode(text);
  if (!isRecord(v) || v.version !== 1 || v.network !== NETWORK) reject();
  const proposal: PublicProposal = {
    version: 1,
    network: NETWORK,
    runId: textField(v.runId, (s) => s.length === 32 && RUN_ID.test(s)),
    issuedAtMs: millis(v.issuedAtMs),
    expiresAtMs: millis(v.expiresAtMs),
    payTo: textField(v.payTo, (s) => StrKey.isValidEd25519PublicKey(s)),
    cappedAgent: textField(v.cappedAgent, (s) => StrKey.isValidEd25519PublicKey(s)),
    aboveCeilingAgent: textField(v.aboveCeilingAgent, (s) => StrKey.isValidEd25519PublicKey(s)),
  };
  if (new Set([proposal.payTo, proposal.cappedAgent, proposal.aboveCeilingAgent]).size !== 3 ||
      text !== proposalText(proposal)) reject();
  fresh(proposal, nowMs);
  return Object.freeze(proposal);
}

export async function proposalFingerprint(proposal: PublicProposal): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(proposalText(proposal)));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function compactAccount(value: AccountReceipt): AccountReceipt {
  const { account, deployTx, adminTx } = value;
  return { account, deployTx, adminTx };
}

export function setupReceiptText(receipt: PublicSetupReceipt): string {
  const { version, network, runId, proposalSha256, capped, aboveCeiling } = receipt;
  return JSON.stringify({ version, network, runId, proposalSha256,
    capped: compactAccount(capped), aboveCeiling: compactAccount(aboveCeiling) });
}

function readAccount(value: unknown): AccountReceipt {
  if (!isRecord(value)) reject();
  return Object.freeze({
    account: textField(value.account, (s) => StrKey.isValidContract(s)),
    deployTx: textField(value.deployTx, (s) => s.length === 64 && SHA256.test(s)),
    adminTx: textField(value.adminTx, (s) => s.length === 64 && SHA256.test(s)),
  });
}

// A syntactically valid and paired packet is not proof; verify the independent chain evidence next.
export async function readSetupReceipt(
  text: string, proposal: PublicProposal, nowMs: number,
): Promise<PublicSetupReceipt> {
  fresh(proposal, nowMs);
  const v = decode(text);
  if (!isRecord(v) || v.version !== 1 || v.network !== NETWORK || v.runId !== proposal.runId ||
      v.proposalSha256 !== await proposalFingerprint(proposal)) reject();
  const capped = readAccount(v.capped);
  const aboveCeiling = readAccount(v.aboveCeiling);
  const receipt: PublicSetupReceipt = {
    version: 1, network: NETWORK, runId: proposal.runId, proposalSha256: v.proposalSha256, capped, aboveCeiling,
  };
  if (capped.account === aboveCeiling.account ||
      new Set([capped.deployTx, capped.adminTx, aboveCeiling.deployTx, aboveCeiling.adminTx]).size !== 4 ||
      text !== setupReceiptText(receipt)) reject();
  return Object.freeze(receipt);
}
