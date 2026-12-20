import { build } from 'esbuild';

const result = await build({
  stdin:{ contents: String.raw`
import { Account, Networks, Operation, StrKey, TransactionBuilder } from '@stellar/stellar-sdk';
import { createBoundedSetupRpc, SETUP_FRIENDBOT_URL } from '../browser/setup-transport.ts';

const G = n => StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(n));
// No keys or signatures; unsigned dummy envelope shape for an intercepted route only.
const fixture = n => new TransactionBuilder(new Account(G(n),'0'),{
  fee:'100',networkPassphrase:Networks.TESTNET,
}).addOperation(Operation.bumpSequence({bumpTo:'1'})).setTimebounds(1,5).build();
const one = fixture(1), other = fixture(2);
const sha = async t => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(t.toXdr()))),
  n => n.toString(16).padStart(2,'0')).join('');
const expiry = () => Date.now()+15000;
const newStop = () => new AbortController();
const arm = (kind, dot=newStop(), end=expiry()) => createBoundedSetupRpc(end,dot.signal,kind);
const rpc = 'https://soroban-testnet.stellar.org/';
const request = (method,params) => ({jsonrpc:'2.0',id:1,method,params});
const no = async fn => {
  try { await fn(); } catch (e) { return e?.message === 'Testnet setup transport refused'; }
  return false;
};

globalThis.transportProbe = async () => {
  const read = arm({kind:'none'});
  const health = (await read.server.getHealth()).status === 'healthy';
  const blockedReadScope = await no(()=>read.server.sendTransaction(one));
  const unknownRpc = await no(()=>read.server.httpClient.post(rpc,request('unknownMethod',null)));
  const wrongHttp = await no(()=>read.server.httpClient.get(rpc));
  const wrongParams = await no(()=>read.server.httpClient.post(rpc,request('getHealth',{extra:true})));
  const oversize = await no(()=>read.server.httpClient.post(rpc,request('simulateTransaction',{
    transaction:'A'.repeat(33000),authMode:undefined,useUpgradedAuth:true,
  })));
  const replyCap = await no(()=>read.server.getNetwork());
  read.close();

  const selected = {kind:'envelope',sha256:await sha(one)};
  const send = arm(selected);
  const alteredEnvelope = await no(()=>send.server.sendTransaction(other));
  const sameTwice = (await Promise.all([no(()=>send.server.sendTransaction(one)),
    no(()=>send.server.sendTransaction(one))])).every(Boolean);
  send.close();

  const fund = arm({kind:'friendbot',feeAddress:G(3)});
  const wrongAddress = await no(()=>fund.server.requestAirdrop(G(2),SETUP_FRIENDBOT_URL));
  const wrongOrigin = await no(()=>fund.server.requestAirdrop(G(3),'https://example.invalid/'));
  const wrongPath = await no(()=>fund.server.requestAirdrop(G(3),SETUP_FRIENDBOT_URL+'wrong'));
  const fundTwice = await no(()=>fund.server.requestAirdrop(G(3),SETUP_FRIENDBOT_URL)) &&
    await no(()=>fund.server.requestAirdrop(G(3),SETUP_FRIENDBOT_URL));
  fund.close();

  const redirect = arm({kind:'friendbot',feeAddress:G(4)});
  const notRedirected = await no(()=>redirect.server.requestAirdrop(G(4),SETUP_FRIENDBOT_URL));
  redirect.close();

  const stopped = newStop();
  const past = arm(selected,stopped);
  stopped.abort();
  const firstAfterCancel = await no(()=>past.server.sendTransaction(one)); past.close();
  const local = arm({kind:'friendbot',feeAddress:G(5)});
  local.close();
  const firstAfterClose = await no(()=>local.server.requestAirdrop(G(5),SETUP_FRIENDBOT_URL));

  // Schedule cancellation after the fence interceptor runs but before the transport adapter runs.
  const gap = newStop(), dispatch = arm(selected,gap);
  dispatch.server.httpClient.interceptors.request.use(c=>{ gap.abort(); return c; });
  const cancelledAtDispatch = await no(()=>dispatch.server.sendTransaction(one)); dispatch.close();

  const short = arm(selected,newStop(),Date.now()+70);
  await new Promise(done=>setTimeout(done,100));
  const expired = await no(()=>short.server.sendTransaction(one)); short.close();

  return {health,blockedReadScope,unknownRpc,wrongHttp,wrongParams,oversize,replyCap,alteredEnvelope,sameTwice,
    wrongAddress,wrongOrigin,wrongPath,fundTwice,notRedirected,firstAfterCancel,firstAfterClose,cancelledAtDispatch,expired};
};
  `,resolveDir:new URL('.',import.meta.url).pathname },
  platform:'browser',target:'es2022',format:'iife',bundle:true,write:false,minify:true,charset:'ascii',
});
process.stdout.write(result.outputFiles[0].text);
