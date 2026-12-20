import { PACKET_MAX_BYTES } from '../src/config.js';
import { proposalFingerprint, proposalText, readProposal, readSetupReceipt, setupReceiptText, type PublicProposal } from '../src/packets.js';

export type Reviewed = Readonly<{ proposal: PublicProposal; fingerprint: string }>;
export const PREVIEW_ORIGIN = 'http://localhost:49173';

export function previewContext(origin: string, path: string, secure: boolean, top: boolean): boolean {
  return secure && top && origin === PREVIEW_ORIGIN && path.length === 49 && /^\/[0-9a-f]{48}$/.test(path);
}

export async function reviewBytes(bytes: Uint8Array, expected: string, now: () => number): Promise<Reviewed> {
  if (bytes.byteLength > PACKET_MAX_BYTES || expected.length !== 64 || !/^[0-9a-f]{64}$/.test(expected)) {
    throw new Error('Cannot review this packet');
  }
  const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const proposal = readProposal(raw, now());
  const fingerprint = await proposalFingerprint(proposal);
  if (expected !== fingerprint) throw new Error('Fingerprint mismatch');
  readProposal(raw, now());
  return Object.freeze({ proposal, fingerprint });
}

// A future trusted adapter can supply only canonical public receipt text, never its SDK response.
// It must NOT be wired to a file picker or any authentication or receipt-producing stub.
export async function exportPublicReceipt(review: Reviewed, receipt: string, now: () => number): Promise<string> {
  if (review.fingerprint !== await proposalFingerprint(review.proposal)) throw new Error('Fingerprint mismatch');
  const saved = await readSetupReceipt(receipt, review.proposal, now());
  readProposal(proposalText(review.proposal), now());
  return setupReceiptText(saved);
}
