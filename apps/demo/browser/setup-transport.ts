import { StrKey, rpc } from '@stellar/stellar-sdk';
import { PAIR_WINDOW_MS, TESTNET_RPC_URL } from '../src/config.js';

export const SETUP_FRIENDBOT_URL = 'https://friendbot.stellar.org/';
const RPC = new URL(TESTNET_RPC_URL).href;
const CAP = 65536;
const TX_CAP = 32768;
const RPC_MS = 10000;
const BAD = 'Testnet setup transport refused';

export type SetupWriteScope = Readonly<{ kind: 'none' }> |
  Readonly<{ kind: 'friendbot'; feeAddress: string }> |
  Readonly<{ kind: 'envelope'; sha256: string }>;
export type BoundedSetupRpc = Readonly<{ server: rpc.Server; close: () => void }>;

function refuse(): never { throw new Error(BAD); }
function record(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && Object.getPrototypeOf(v) === Object.prototype;
}
function keys(v: Record<string, unknown>, names: readonly string[]): boolean {
  return Object.keys(v).length === names.length && names.every(n => Object.hasOwn(v,n));
}
function hash(v: unknown): v is string {
  return typeof v === 'string' && v.length === 64 && /^[0-9a-f]{64}$/.test(v);
}
function base64(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= max && v.length % 4 === 0 &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(v) && btoa(atob(v)) === v;
}

function packed(data: unknown) {
  if (!record(data) || !keys(data,['jsonrpc','id','method','params']) || data.jsonrpc !== '2.0' || data.id !== 1) refuse();
  const { method, params } = data;
  if (method === 'getHealth' || method === 'getNetwork' || method === 'getLatestLedger') {
    if (params !== null) refuse();
  } else {
    if (!record(params)) refuse();
    switch (method) {
      case 'getTransaction':
        if (!keys(params,['hash']) || !hash(params.hash)) refuse();
        break;
      case 'getLedgerEntries':
        if (!keys(params,['keys']) || !Array.isArray(params.keys) || !params.keys.length || params.keys.length > 8 ||
            !Array.from(params.keys).every(k => base64(k,4096))) refuse();
        break;
      case 'simulateTransaction':
        if (!keys(params,['transaction','authMode','useUpgradedAuth']) || !base64(params.transaction,TX_CAP) ||
            (params.authMode !== undefined && params.authMode !== 'enforce') || params.useUpgradedAuth !== true) refuse();
        break;
      case 'sendTransaction':
        if (!keys(params,['transaction']) || !base64(params.transaction,TX_CAP)) refuse();
        return { body: data, envelope: params.transaction };
      default: refuse();
    }
  }
  return { body: data, envelope: undefined };
}

async function digest(text: string): Promise<string> {
  const b = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return Array.from(new Uint8Array(b),n=>n.toString(16).padStart(2,'0')).join('');
}

// Capture the fixed endpoint, one write intent and the SDK's own bounded adapter.
// This constructs no accounts, signs nothing and cannot create live authorization.
export function createBoundedSetupRpc(expiryMs: number, stop: AbortSignal, write: SetupWriteScope): BoundedSetupRpc {
  const now = Date.now(), window = expiryMs - now;
  if (!Number.isSafeInteger(expiryMs) || window <= 0 || window > PAIR_WINDOW_MS) refuse();
  const elapsedEnd = performance.now() + window;
  let address: string | undefined, expected: string | undefined;
  switch (write.kind) {
    case 'none': break;
    case 'friendbot':
      if (!StrKey.isValidEd25519PublicKey(write.feeAddress)) refuse();
      address = SETUP_FRIENDBOT_URL + '?addr=' + encodeURIComponent(write.feeAddress);
      break;
    case 'envelope':
      if (!hash(write.sha256)) refuse();
      expected = write.sha256;
      break;
    default: refuse();
  }
  const ctl = new AbortController();
  const lifetime = AbortSignal.any([ctl.signal,stop]);
  const server = new rpc.Server(RPC,{allowHttp:false});
  const client = server.httpClient, adapter = client.defaults.adapter;
  if (!adapter) refuse();
  const sdkHeaders = new Headers(client.defaults.headers);
  if (Array.from(sdkHeaders.keys()).sort().join(',') !== 'x-client-name,x-client-version' ||
      sdkHeaders.get('x-client-name') !== 'js-stellar-sdk' || sdkHeaders.get('x-client-version') !== '17.4.0') refuse();
  let sent = false;
  function remaining() {
    const left = Math.min(expiryMs-Date.now(),elapsedEnd-performance.now());
    if (lifetime.aborted || left < 1) refuse();
    return Math.min(RPC_MS,Math.floor(left));
  }
  client.interceptors.request.use(c => ({
    ...c,
    // Run our last check at the SDK adapter invocation rather than in an earlier interceptor
    // microtask. No later async phase between the final liveness check and invoking native fetch.
    adapter: async cfg => {
      try {
        remaining();
        if (cfg.method !== 'post') refuse();
        const url = cfg.url;
        let body: string | undefined, mutating = false;
        if (cfg.data === undefined && address !== undefined && url === address) {
          mutating = true;
        } else if (url === RPC) {
          const packet = packed(cfg.data);
          body = JSON.stringify(packet.body);
          if (body.length > CAP) refuse();
          if (packet.envelope !== undefined) {
            if (expected === undefined || sent || await digest(packet.envelope) !== expected) refuse();
            mutating = true;
          }
        } else refuse();
        if (mutating) {
          if (sent) refuse();
          sent = true; // A lost response does not restore the single write budget.
        }
        const signal = AbortSignal.any([lifetime,AbortSignal.timeout(remaining())]);
        const headers = new Headers(sdkHeaders);
        if (body !== undefined) headers.set('Content-Type','application/json');
        const response = await adapter({
          url, method:'post', data:body,headers,maxContentLength:CAP,maxRedirects:0,timeout:undefined,
          fetchOptions:{ signal, credentials:'omit', referrerPolicy:'no-referrer', cache:'no-store' },
        });
        remaining();
        const result: unknown = response.data;
        if (!record(result) || Object.hasOwn(result,'error')) refuse();
        return response;
      } catch {
        return refuse();
      }
    },
  }));
  return Object.freeze({server,close:() => ctl.abort()});
}
