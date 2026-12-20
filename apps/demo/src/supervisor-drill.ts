import { readProposal, readSetupReceipt } from './packets.js';

export type PacketDrillStop = 'offline/paired-not-verified' | 'offline/invalid-packet' | 'offline/expired' | 'offline/cancelled';
export type PacketDrillPhase = 'offline/waiting' | 'offline/checking-packet' | PacketDrillStop;
export type PacketOnlyDrill = Readonly<{
  mode: 'offline-packet-only';
  phase: () => PacketDrillPhase;
  offerFixture: (receiptWire: string) => Promise<PacketDrillStop>;
  cancel: () => void;
  stopped: Promise<PacketDrillStop>;
}>;

// The fixture input is public packet text only. No chain adapter, wallet, socket or caller of live code.
export function startPacketOnlyDrill(proposalWire: string, signal: AbortSignal): PacketOnlyDrill {
  const started = Date.now();
  const elapsedStart = performance.now();
  let paired: ReturnType<typeof readProposal> | undefined = readProposal(proposalWire, started);
  const expires = paired.expiresAtMs;
  const issued = paired.issuedAtMs;
  const elapsedLimit = expires - started; // readProposal already bounds this by PAIR_WINDOW_MS.
  let phase: PacketDrillPhase = 'offline/waiting';
  let alarm: ReturnType<typeof setTimeout> | undefined;
  let resolve!: (outcome: PacketDrillStop) => void;
  const stopped = new Promise<PacketDrillStop>(done => { resolve = done; });
  const active = () => phase === 'offline/waiting' || phase === 'offline/checking-packet';
  function finish(outcome: PacketDrillStop) {
    if (!active()) return;
    phase = outcome;
    paired = undefined;
    if (alarm !== undefined) clearTimeout(alarm);
    signal.removeEventListener('abort', cancel);
    resolve(outcome);
  }
  function cancel() { finish('offline/cancelled'); }
  function checkDeadline() {
    const wall = Date.now();
    if (active() && (wall < issued || wall >= expires || performance.now() - elapsedStart >= elapsedLimit)) {
      finish('offline/expired');
    }
  }
  function offerFixture(receiptWire: string) {
    checkDeadline();
    if (phase !== 'offline/waiting' || !paired) return stopped;
    phase = 'offline/checking-packet';
    // One bounded parse/digest. No I/O, retry, receipt export, trust token, or transition to a live state.
    void readSetupReceipt(receiptWire, paired, Date.now()).then(
      () => { checkDeadline(); finish('offline/paired-not-verified'); },
      () => { checkDeadline(); finish('offline/invalid-packet'); },
    );
    return stopped;
  }
  if (signal.aborted) cancel();
  else {
    signal.addEventListener('abort', cancel, {once:true});
    alarm = setTimeout(() => finish('offline/expired'), elapsedLimit);
  }
  return Object.freeze({mode:'offline-packet-only',phase:() => { checkDeadline(); return phase; },
    offerFixture,cancel,stopped});
}
