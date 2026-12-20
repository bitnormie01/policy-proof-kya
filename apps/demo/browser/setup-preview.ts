import { PACKET_MAX_BYTES } from '../src/config.js';
import { mountNativeSetup } from './native-setup.js';
import { previewContext } from './review.js';

function find<T extends Element>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error('Incomplete setup review page');
  return el;
}
const proposal = find<HTMLInputElement>('#proposal');
const digest = find<HTMLInputElement>('#fingerprint');
const panel = find<HTMLElement>('#panel');
const review = find<HTMLButtonElement>('#review');
const status = find<HTMLOutputElement>('#state');
const context = () => previewContext(location.origin, location.pathname, isSecureContext, top === self) &&
  !location.search && !location.hash && !navigator.serviceWorker?.controller;
let closed = false, epoch = 0, dispose: (()=>void)|undefined;
function discard() {
  epoch++; dispose?.(); dispose = undefined; panel.replaceChildren();
}
function refresh() {
  discard(); const selected = proposal.files?.[0];
  review.disabled = closed || !context() || !selected || selected.size > PACKET_MAX_BYTES ||
    digest.value.length !== 64 || !/^[0-9a-f]{64}$/.test(digest.value);
  status.textContent = review.disabled ? 'Select a small proposal and enter its separate fingerprint.' : 'Ready to inspect the proposed Testnet setup.';
}
if (context()) {
  proposal.disabled = digest.disabled = false;
  proposal.addEventListener('change',refresh); digest.addEventListener('input',refresh);
  refresh();
  review.addEventListener('click',async event => {
    if (closed || review.disabled || !context() || !event.isTrusted || !navigator.userActivation?.isActive ||
        !document.hasFocus() || document.visibilityState !== 'visible') return;
    discard();
    const selected = proposal.files?.[0], expected = digest.value, token = epoch;
    review.disabled = true; status.textContent = 'Checking a public proposal only.';
    if (!selected || selected.size > PACKET_MAX_BYTES) { refresh(); return; }
    try {
      const bytes = new Uint8Array(await selected.arrayBuffer());
      if (token !== epoch || closed || !context()) return;
      const section = document.createElement('section');
      panel.replaceChildren(section);
      const finished = await mountNativeSetup(section,bytes,expected);
      if (token !== epoch || closed || !context()) { finished(); section.remove(); return; }
      dispose = finished;
      status.textContent = 'Inspection finished. Native setup remains locked in this build.';
    } catch {
      if (token === epoch && !closed) { discard(); status.textContent = 'Public proposal inspection unavailable.'; }
    }
  });
  window.addEventListener('pagehide',()=>{closed = true; discard();}, {once:true});
}
