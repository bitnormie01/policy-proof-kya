import { DAILY_ABOVE_CEILING_STROOPS, DAILY_CEILING_STROOPS, LIMIT_PERIOD_LEDGERS, PACKET_MAX_BYTES, PAYMENT_STROOPS, XLM_SAC } from '../src/config.js';
import { proposalText, readProposal } from '../src/packets.js';
import { previewContext, reviewBytes, type Reviewed } from './review.js';

function need<T extends Element>(selector: string): T {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error('Incomplete preview document');
  return node;
}
const file = need<HTMLInputElement>('#proposal');
const digest = need<HTMLInputElement>('#digest');
const confirm = need<HTMLButtonElement>('#review');
const reset = need<HTMLButtonElement>('#cancel');
const status = need<HTMLOutputElement>('#status');
const details = need<HTMLElement>('#details');
const contextOK = () => previewContext(location.origin, location.pathname, isSecureContext, top === self) &&
  !location.search && !location.hash && !navigator.serviceWorker?.controller;
let epoch = 0;
let current: Reviewed | undefined;
function clear(note: string) {
  epoch++;
  current = undefined;
  details.textContent = '';
  status.textContent = note;
  confirm.disabled = true;
}
function cancel() {
  clear('Cancelled. Nothing was created or sent.');
  file.value = ''; digest.value = '';
}
async function inspect() {
  clear('Enter the independent chat fingerprint and select its matching public proposal.');
  const chosen = file.files?.[0];
  if (!contextOK() || !chosen || chosen.size > PACKET_MAX_BYTES || digest.value.length !== 64) return;
  const version = epoch;
  try {
    const checked = await reviewBytes(new Uint8Array(await chosen.arrayBuffer()), digest.value, Date.now);
    if (version !== epoch || !contextOK()) return;
    current = checked;
    const p = checked.proposal;
    details.textContent = [
      'Offline proposal review only; no native setup or payment.',
      'Network: ' + p.network, 'Run: ' + p.runId,
      'Fingerprint: ' + checked.fingerprint, 'Expires: ' + new Date(p.expiresAtMs).toISOString(),
      'Recipient: ' + p.payTo, 'XLM asset: ' + XLM_SAC, 'Price (stroops): ' + PAYMENT_STROOPS,
      'A (capped): ' + p.cappedAgent + ' / ' + DAILY_CEILING_STROOPS + ' stroops',
      'B (above merchant ceiling, still capped): ' + p.aboveCeilingAgent + ' / ' + DAILY_ABOVE_CEILING_STROOPS + ' stroops',
      'Each cap period: ' + LIMIT_PERIOD_LEDGERS + ' ledgers',
    ].join('\n');
    status.textContent = 'Fingerprint matched. Review the details.';
    confirm.disabled = false;
  } catch {
    if (version === epoch) clear('Invalid, expired or mismatched public proposal.');
  }
}
if (contextOK()) {
  status.textContent = 'Offline review ready. Native setup unavailable.';
  file.disabled = false; digest.disabled = false; reset.disabled = false;
  file.onchange = () => { void inspect(); };
  digest.oninput = () => { void inspect(); };
  reset.onclick = cancel;
  confirm.onclick = () => {
    try {
      if (!contextOK() || !current) throw new Error();
      readProposal(proposalText(current.proposal), Date.now());
      confirm.disabled = true;
      status.textContent = 'Review acknowledged. No account, receipt or payment was created.';
    } catch {
      clear('Review expired or unavailable.');
    }
  };
  window.addEventListener('pagehide', cancel);
}
