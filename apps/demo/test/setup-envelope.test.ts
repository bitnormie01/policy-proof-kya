import { createHash } from 'node:crypto';
import { Account, Contract, StrKey, TransactionBuilder } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { captureSetupEnvelope, checkSetupBirth, checkSetupEnvelope, setupEnvelopeDigest } from '../browser/setup-envelope.js';
import { TESTNET_PASSPHRASE } from '../src/config.js';

// Public encodings for a benign unsigned read template. No native account, signing key or auth entry.
const from = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(21));
const contract = StrKey.encodeContract(new Uint8Array(32).fill(22));
const time = Math.floor(Date.now()/1000);
const now = time * 1000;
const deadline = now + 30000;
function unsigned(fee = '100', age?: bigint, gap?: number) {
  const b = new TransactionBuilder(new Account(from,'99'),{fee,networkPassphrase:TESTNET_PASSPHRASE})
    .addOperation(new Contract(contract).call('balance'))
    .setTimebounds(0,time+20);
  if (age !== undefined) b.setMinAccountSequenceAge(age);
  if (gap !== undefined) b.setMinAccountSequenceLedgerGap(gap);
  return b.build();
}

describe('fixed setup envelope admission (offline, unsigned data only)', () => {
  it('bounds payer, sequence, fee and time on an inert envelope', () => {
    const t = unsigned(), op = checkSetupEnvelope(t,from,'100',now,deadline);
    expect(op.type).toBe('invokeHostFunction');
    expect(()=>checkSetupEnvelope(t,contract,'100',now,deadline)).toThrow();
    expect(()=>checkSetupEnvelope(t,from,'101',now,deadline)).toThrow();
    expect(()=>checkSetupEnvelope(unsigned('2000001'),from,'100',now,deadline)).toThrow();
    expect(()=>checkSetupEnvelope(unsigned('100',1n),from,'100',now,deadline)).toThrow();
    expect(()=>checkSetupEnvelope(unsigned('100',0n,1),from,'100',now,deadline)).toThrow();
    expect(checkSetupEnvelope(unsigned('100',0n,0),from,'100',now,deadline).type).toBe('invokeHostFunction');
    expect(()=>checkSetupEnvelope(t,from,'100',now+20000,deadline)).toThrow();
    expect(()=>checkSetupEnvelope(t,from,'100',now,now+19000)).toThrow();
  });
  it('rejects an unsigned envelope and a read-only operation as wallet birth', () => {
    const t = unsigned(), op = checkSetupEnvelope(t,from,'100',now,deadline);
    expect(()=>captureSetupEnvelope(t.toXdr(),from,'100',now,deadline)).toThrow();
    expect(()=>checkSetupBirth(op,from,contract,'0'.repeat(64),'1'.repeat(64))).toThrow();
  });
  it('uses exact canonical text for the transport digest, not the transaction hash', async () => {
    const t = unsigned(), raw = t.toXdr();
    const transport = await setupEnvelopeDigest(raw);
    expect(transport).toBe(createHash('sha256').update(raw,'utf8').digest('hex'));
    expect(transport).not.toBe(Buffer.from(t.hash()).toString('hex'));
    await expect(setupEnvelopeDigest(raw+'\n')).rejects.toThrow();
    await expect(setupEnvelopeDigest(raw.repeat(32768))).rejects.toThrow();
  });
});
