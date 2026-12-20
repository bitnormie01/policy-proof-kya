import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { StrKey } from '@stellar/stellar-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { proposalFingerprint, proposalText, setupReceiptText, type PublicProposal } from '../src/packets.js';
import { startPacketOnlyDrill } from '../src/supervisor-drill.js';

const T = 1000000;
const bytes = (n: number) => new Uint8Array(32).fill(n);
const p: PublicProposal = { version: 1, network: 'stellar:testnet', runId: 'a'.repeat(32),
  issuedAtMs: T, expiresAtMs: T + 1000, payTo: StrKey.encodeEd25519PublicKey(bytes(1)),
  cappedAgent: StrKey.encodeEd25519PublicKey(bytes(2)), aboveCeilingAgent: StrKey.encodeEd25519PublicKey(bytes(3)) };
const proposal = () => proposalText(p);
const receipt = async () => setupReceiptText({ version: 1, network: 'stellar:testnet', runId: p.runId,
  proposalSha256: await proposalFingerprint(p),
  capped: { account: StrKey.encodeContract(bytes(4)), deployTx:'1'.repeat(64), adminTx:'2'.repeat(64) },
  aboveCeiling: { account: StrKey.encodeContract(bytes(5)), deployTx:'3'.repeat(64), adminTx:'4'.repeat(64) } });
const start = (ac = new AbortController()) => startPacketOnlyDrill(proposal(), ac.signal);

describe('cloud packet-only lifecycle, never setup proof or payment', () => {
  beforeEach(() => { vi.useFakeTimers({now:T, toFake:['Date','setTimeout','clearTimeout','performance']}); });
  afterEach(() => { vi.useRealTimers(); });

  it('starts idle, offers only the offline fixture port and a read-only phase, opens no live phase', async () => {
    const s = start();
    expect(Object.keys(s).sort()).toEqual(['cancel','mode','offerFixture','phase','stopped']);
    expect(Object.isFrozen(s)).toBe(true);
    expect([s.mode,s.phase()]).toEqual(['offline-packet-only','offline/waiting']);
    s.cancel();
    expect(await s.stopped).toBe('offline/cancelled');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('pairs one canonical file, never verifies a fixture or returns it as evidence', async () => {
    const text = await receipt();
    const s = start();
    const first = s.offerFixture(text);
    expect(s.phase()).toBe('offline/checking-packet');
    expect(s.offerFixture('second input is ignored')).toBe(first);
    expect(await first).toBe('offline/paired-not-verified');
    expect(s.offerFixture(text)).toBe(first);
    s.cancel();
    expect(s.phase()).toBe('offline/paired-not-verified');
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['run','fingerprint','malformed'])('discards %s mismatch without exposing text or permitting retry', async (kind) => {
    const wire = await receipt();
    const bad = kind === 'run' ? wire.replace(p.runId,'b'.repeat(32)) :
      kind === 'fingerprint' ? wire.replace(await proposalFingerprint(p),'0'.repeat(64)) : 'private diagnostic marker';
    const s = start();
    expect(await s.offerFixture(bad)).toBe('offline/invalid-packet');
    expect(await s.offerFixture(wire)).toBe('offline/invalid-packet');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects an expired or future proposal before owning any timer', () => {
    vi.setSystemTime(T + 1000);
    expect(() => start()).toThrow('Invalid or expired public demo packet');
    vi.setSystemTime(T - 1);
    expect(() => start()).toThrow('Invalid or expired public demo packet');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('uses the remaining paired window rather than restarting it at drill creation', async () => {
    vi.setSystemTime(T + 750);
    const s = start();
    vi.advanceTimersByTime(249);
    expect(s.phase()).toBe('offline/waiting');
    vi.advanceTimersByTime(1);
    expect(await s.stopped).toBe('offline/expired');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a wall clock rollback cannot extend the independent elapsed deadline', async () => {
    vi.setSystemTime(T + 500);
    const s = start();
    vi.setSystemTime(T + 100);
    vi.advanceTimersByTime(500);
    expect(await s.stopped).toBe('offline/expired');
  });

  it('a wall-clock jump while local digest work is pending cannot produce even a paired label', async () => {
    const wire = await receipt();
    const s = start();
    const pending = s.offerFixture(wire);
    vi.setSystemTime(T + 1000);
    expect(await pending).toBe('offline/expired');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('pre-abort and abort during checking are terminal and the handler is detached', async () => {
    const ac = new AbortController();
    ac.abort();
    expect(await start(ac).stopped).toBe('offline/cancelled');
    const ac2 = new AbortController();
    const remove = vi.spyOn(ac2.signal,'removeEventListener');
    const wire = await receipt();
    const s = start(ac2);
    const pending = s.offerFixture(wire);
    ac2.abort();
    expect(await pending).toBe('offline/cancelled');
    await proposalFingerprint(p);
    expect(s.phase()).toBe('offline/cancelled');
    expect(remove).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('the real CLI entrypoint fails closed even if given a live-looking argument', () => {
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const result = spawnSync(process.execPath,['--import','tsx','apps/demo/src/main.ts','--live'],{
      cwd:root, timeout:5000, encoding:'utf8', env:{ PATH:process.env.PATH },
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr.trim()).toBe('Demo unavailable: genuine setup and independent receipt verification are not integrated. No payment attempted.');
  });
});
