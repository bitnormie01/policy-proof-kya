import { StrKey } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import {
  DAILY_ABOVE_CEILING_STROOPS, DAILY_CEILING_STROOPS, NETWORK, PACKET_MAX_BYTES, PAIR_WINDOW_MS, PAYMENT_STROOPS,
} from '../src/config.js';
import {
  proposalFingerprint, proposalText, readProposal, readSetupReceipt, setupReceiptText,
  type PublicProposal, type PublicSetupReceipt,
} from '../src/packets.js';

const NOW = 1000000;
// Opaque fixed test bytes only: no key generation, signature or live account access.
const fixtureAddress = (n: number): Uint8Array => new Uint8Array(32).fill(n);
const proposal: PublicProposal = {
  version: 1, network: NETWORK, runId: 'a'.repeat(32), issuedAtMs: NOW,
  expiresAtMs: NOW + PAIR_WINDOW_MS, payTo: StrKey.encodeEd25519PublicKey(fixtureAddress(1)),
  cappedAgent: StrKey.encodeEd25519PublicKey(fixtureAddress(2)),
  aboveCeilingAgent: StrKey.encodeEd25519PublicKey(fixtureAddress(3)),
};
const invalid = 'Invalid or expired public demo packet';

async function receipt(): Promise<PublicSetupReceipt> {
  return {
    version: 1, network: NETWORK, runId: proposal.runId, proposalSha256: await proposalFingerprint(proposal),
    capped: { account: StrKey.encodeContract(fixtureAddress(4)), deployTx: '1'.repeat(64), adminTx: '2'.repeat(64) },
    aboveCeiling: { account: StrKey.encodeContract(fixtureAddress(5)), deployTx: '3'.repeat(64), adminTx: '4'.repeat(64) },
  };
}

describe('public demo handoff', () => {
  it('fixes Testnet and leaves both caps above price, with one above the merchant ceiling', () => {
    expect(NETWORK).toBe('stellar:testnet');
    expect(PAYMENT_STROOPS).toBe(1000000n);
    expect(DAILY_CEILING_STROOPS).toBe(50000000n);
    expect(DAILY_ABOVE_CEILING_STROOPS).toBe(60000000n);
  });

  it('round-trips and fingerprints the exact known public proposal', async () => {
    const raw = proposalText(proposal);
    expect(readProposal(raw, NOW)).toEqual(proposal);
    const fingerprint = await proposalFingerprint(readProposal(raw, NOW));
    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(await proposalFingerprint({ ...proposal, runId: 'b'.repeat(32) })).not.toBe(fingerprint);
  });

  it('refuses expired, too long, or not-yet-issued windows', () => {
    expect(() => readProposal(proposalText(proposal), proposal.expiresAtMs)).toThrow(invalid);
    expect(() => readProposal(proposalText(proposal), NOW - 1)).toThrow(invalid);
    expect(() => readProposal(proposalText({ ...proposal, expiresAtMs: proposal.expiresAtMs + 1 }), NOW)).toThrow(invalid);
  });

  it('refuses wrong network, duplicate keys, invalid and oversized inputs', () => {
    expect(() => readProposal(proposalText(proposal).replace(NETWORK, 'stellar:pubnet'), NOW)).toThrow(invalid);
    expect(() => readProposal(proposalText({ ...proposal, cappedAgent: proposal.payTo }), NOW)).toThrow(invalid);
    expect(() => readProposal(' '.repeat(PACKET_MAX_BYTES + 1), NOW)).toThrow(invalid);
    expect(() => readProposal('{', NOW)).toThrow(invalid);
  });

  it('rejects duplicate, unknown and hidden bytes, never echoes discarded fields', () => {
    const raw = proposalText(proposal);
    expect(() => readProposal(raw.replace('"version":1', '"version":1,"version":1'), NOW)).toThrow(invalid);
    expect(() => readProposal(raw.replace('"version":1', '"extra":"unexpected","version":1'), NOW)).toThrow(invalid);
    expect(() => readProposal(raw + '\n', NOW)).toThrow(invalid);
  });

  it('accepts only the paired receipt layout; this is not chain evidence', async () => {
    const result = await receipt();
    const raw = setupReceiptText(result);
    await expect(readSetupReceipt(raw, proposal, NOW)).resolves.toEqual(result);
    await expect(readSetupReceipt(raw, { ...proposal, runId: 'b'.repeat(32) }, NOW)).rejects.toThrow(invalid);
    await expect(readSetupReceipt(raw, { ...proposal, payTo: proposal.aboveCeilingAgent }, NOW)).rejects.toThrow(invalid);
    await expect(readSetupReceipt(raw, proposal, proposal.expiresAtMs)).rejects.toThrow(invalid);
  });

  it('rejects cross-role reuse, duplicated hashes and unsolicited nested data', async () => {
    const result = await receipt();
    const dupAccount = { ...result, aboveCeiling: { ...result.aboveCeiling, account: result.capped.account } };
    const dupHash = { ...result, aboveCeiling: { ...result.aboveCeiling, adminTx: result.capped.deployTx } };
    await expect(readSetupReceipt(setupReceiptText(dupAccount), proposal, NOW)).rejects.toThrow(invalid);
    await expect(readSetupReceipt(setupReceiptText(dupHash), proposal, NOW)).rejects.toThrow(invalid);
    const invalidExtra = setupReceiptText(result).replace('"deployTx":', '"verified":true,"deployTx":');
    await expect(readSetupReceipt(invalidExtra, proposal, NOW)).rejects.toThrow(invalid);
  });
});
