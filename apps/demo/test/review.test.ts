import { StrKey } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { NETWORK, PAIR_WINDOW_MS } from '../src/config.js';
import { proposalFingerprint, proposalText, setupReceiptText, type PublicProposal } from '../src/packets.js';
import { exportPublicReceipt, previewContext, reviewBytes } from '../browser/review.js';

const now = 100;
const addr = (n: number) => StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(n));
const p: PublicProposal = { version: 1, network: NETWORK, runId: 'a'.repeat(32), issuedAtMs: now,
  expiresAtMs: now + PAIR_WINDOW_MS, payTo: addr(1), cappedAgent: addr(2), aboveCeilingAgent: addr(3) };
const bytes = (s: string) => new TextEncoder().encode(s);
const make = async () => reviewBytes(bytes(proposalText(p)), await proposalFingerprint(p), () => now);

describe('offline public proposal review', () => {
  it('requires the exact trustworthy top-level localhost URL shape', () => {
    const h = 'http://localhost:49173', path = '/' + 'a'.repeat(48);
    expect(previewContext(h, path, true, true)).toBe(true);
    for (const bad of ['http://127.0.0.1:49173','http://localhost:49174','https://localhost:49173']) {
      expect(previewContext(bad, path, true, true)).toBe(false);
    }
    expect(previewContext(h, path, false, true)).toBe(false);
    expect(previewContext(h, path, true, false)).toBe(false);
    expect(previewContext(h, path + '/', true, true)).toBe(false);
  });
  it('compares against an independently supplied fingerprint', async () => {
    expect((await make()).proposal).toEqual(p);
    await expect(reviewBytes(bytes(proposalText(p)), '0'.repeat(64), () => now)).rejects.toThrow();
  });
  it('rejects BOM, trailing LF, invalid UTF-8, oversized and expired packets', async () => {
    const digest = await proposalFingerprint(p);
    for (const b of [bytes('\ufeff' + proposalText(p)), bytes(proposalText(p) + '\n'), new Uint8Array([0xff]), new Uint8Array(4097)]) {
      await expect(reviewBytes(b, digest, () => now)).rejects.toThrow();
    }
    await expect(reviewBytes(bytes(proposalText(p)), digest, () => p.expiresAtMs)).rejects.toThrow();
  });
  it('exports only canonical paired public fields, never claims proof', async () => {
    const reviewed = await make();
    const contract = (n: number) => StrKey.encodeContract(new Uint8Array(32).fill(n));
    const raw = setupReceiptText({ version: 1, network: NETWORK, runId: p.runId, proposalSha256: reviewed.fingerprint,
      capped: { account: contract(4), deployTx: '1'.repeat(64), adminTx: '2'.repeat(64) },
      aboveCeiling: { account: contract(5), deployTx: '3'.repeat(64), adminTx: '4'.repeat(64) } });
    await expect(exportPublicReceipt(reviewed, raw, () => now)).resolves.toBe(raw);
    await expect(exportPublicReceipt(reviewed, raw.replace('"capped":', '"verified":true,"capped":'), () => now)).rejects.toThrow();
    await expect(exportPublicReceipt(reviewed, raw, () => p.expiresAtMs)).rejects.toThrow();
  });
});
