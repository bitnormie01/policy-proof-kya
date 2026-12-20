import { PACKET_MAX_BYTES } from '../src/config.js';
import { proposalText, readProposal } from '../src/packets.js';
import { exportPublicReceipt, previewContext, type Reviewed } from './review.js';

function localContext(host: HTMLElement): boolean {
  return host.isConnected && host.ownerDocument === document &&
    previewContext(location.origin,location.pathname,isSecureContext,top === self) &&
    !location.search && !location.hash && !navigator.serviceWorker?.controller;
}

// Byte validation and explicit local delivery only. This helper cannot establish on-chain proof.
export async function mountPublicSetupReceiptDownload(
  host: HTMLElement, review: Reviewed, receipt: string, signal: AbortSignal,
): Promise<void> {
  const unavailable = () => new Error('Public setup receipt unavailable');
  if (signal.aborted || !localContext(host)) throw unavailable();

  const proposal = proposalText(review.proposal);
  const started = Date.now();
  const checked = readProposal(proposal,started);
  const end = performance.now() + checked.expiresAtMs - started;
  const fresh = () => {
    if (signal.aborted || !localContext(host) || performance.now() >= end) throw unavailable();
    readProposal(proposal,Date.now());
  };
  let body: string | undefined = await exportPublicReceipt({proposal:checked,fingerprint:review.fingerprint},receipt,Date.now);
  fresh();
  const filename = 'kya-setup-' + checked.runId + '.json';
  const status = document.createElement('output');
  status.setAttribute('aria-live','polite');
  status.textContent = 'Public setup receipt only. This file is not independent cloud proof.';
  const download = document.createElement('button');
  download.type = 'button';
  download.textContent = 'Download public setup receipt';
  const listeners = new AbortController();
  let url: string | undefined, revokeTimer: number | undefined;

  function revoke() {
    if (revokeTimer !== undefined) {
      window.clearTimeout(revokeTimer);
      revokeTimer = undefined;
    }
    if (url !== undefined) {
      URL.revokeObjectURL(url);
      url = undefined;
    }
  }
  function cleanUp() {
    body = undefined;
    revoke();
    listeners.abort();
    download.remove();
    status.remove();
  }
  signal.addEventListener('abort',cleanUp,{once:true,signal:listeners.signal});
  window.addEventListener('pagehide',cleanUp,{once:true,signal:listeners.signal});
  download.addEventListener('click',event => {
    if (download.disabled || event.currentTarget !== download || download.parentElement !== host ||
        !event.isTrusted || !navigator.userActivation?.isActive || !document.hasFocus() ||
        document.visibilityState !== 'visible') return;
    download.disabled = true;
    let link: HTMLAnchorElement | undefined;
    try {
      fresh();
      if (body === undefined) throw unavailable();
      const bytes = new TextEncoder().encode(body);
      body = undefined;
      if (bytes.byteLength > PACKET_MAX_BYTES) throw unavailable();
      url = URL.createObjectURL(new Blob([bytes],{type:'application/json'}));
      link = document.createElement('a');
      link.hidden = true;
      link.href = url;
      link.download = filename;
      host.append(link);
      revokeTimer = window.setTimeout(revoke,1000);
      link.click();
      status.textContent = 'Download requested. Independent Testnet verification is still required.';
    } catch {
      body = undefined;
      revoke();
      status.textContent = 'Public setup receipt unavailable or expired. No download requested.';
    } finally {
      link?.remove();
    }
  },{signal:listeners.signal});
  host.append(download,status);
}
