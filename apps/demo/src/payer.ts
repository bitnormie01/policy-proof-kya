import { StrKey } from '@stellar/stellar-sdk';
import { decodePaymentRequiredHeader, encodePaymentRequiredHeader, decodePaymentResponseHeader, encodePaymentResponseHeader } from '@x402/core/http';
import { NETWORK, PAYMENT_STROOPS, XLM_SAC } from './config.js';
import { proposalFingerprint, readProposal, type PublicProposal } from './packets.js';

export type PayerRole = 'capped' | 'aboveCeiling';
// Constructed by the supervisor from independently verified, same-session chain evidence.
// Never construct from a user packet alone. No signing authority is represented by these strings.
export type PayerBinding = Readonly<{ role:PayerRole; runId:string; proposalSha256:string; account:string; agent:string; ruleId:number; }>;
export type ScopedIntent = Readonly<{ url:string; account:string; agent:string; ruleId:number; role:PayerRole; runId:string; network:typeof NETWORK; asset:typeof XLM_SAC; payTo:string; amount:string; maxTimeoutSeconds:300; areFeesSponsored:true; maxFacilitatorFeeStroops:2000000; deadlineMs:number; }>;
export type ChallengeEnvelope = Readonly<{ status:number; url:string; redirected:boolean; requiredHeader:string | null; }>;
export type ReplyEnvelope = Readonly<{ status:number; url:string; redirected:boolean; responseHeader:string | null; bodyText:string; }>;
export type PayerPort = Readonly<{ getChallenge:(url:string, signal:AbortSignal) => Promise<ChallengeEnvelope>; submitScopedOnce:(intent:ScopedIntent, signal:AbortSignal) => Promise<ReplyEnvelope>; }>;
export type PayerObservation = Readonly<{status:200; account:string; signedRuleId:number; item:'agent-report'; reportedTx:string}> | Readonly<{status:403; account:string; signedRuleId:number; error:'403: unbounded agent'; reason:'unbounded_agent'; failedRuleId:number; reportedTx:null}>;

const timeout = 300;
const amount = PAYMENT_STROOPS.toString();
const headerLimit = 8192;
const bodyLimit = 64 * 1024;
function refuse(): never { throw new Error('Payer checks refused'); }
function obj(x:unknown): x is Record<string,unknown> {
  return x !== null && typeof x === 'object' && !Array.isArray(x);
}
function keys(x:unknown, names:string[]): x is Record<string,unknown> {
  return obj(x) && Object.keys(x).length === names.length && names.every(k => Object.hasOwn(x,k));
}
function singleton(x:unknown, wanted:unknown): boolean {
  return Array.isArray(x) && x.length === 1 && x[0] === wanted;
}
function smallHeader(x:string | null): string {
  if (typeof x !== 'string' || x.length === 0 || x.length > headerLimit) refuse();
  return x;
}
// The pinned SDK emits minified, base64 JSON. Exact round trip rejects ambiguous duplicate keys.
function offer(envelope:ChallengeEnvelope, url:string, payTo:string): void {
  if (envelope.status !== 402 || envelope.url !== url || envelope.redirected !== false) refuse();
  const raw = smallHeader(envelope.requiredHeader);
  const decoded = decodePaymentRequiredHeader(raw);
  if (encodePaymentRequiredHeader(decoded) !== raw) refuse();
  const x:unknown = decoded;
  if (!keys(x,['x402Version','error','resource','accepts']) || x.x402Version !== 2 ||
      x.error !== 'Payment required' || !keys(x.resource,['url','description','mimeType']) ||
      x.resource.url !== url || x.resource.description !== 'Agent report (0.1 XLM)' ||
      x.resource.mimeType !== 'application/json' || !Array.isArray(x.accepts) || x.accepts.length !== 1) refuse();
  const r:unknown = x.accepts[0];
  if (!keys(r,['scheme','network','amount','asset','payTo','maxTimeoutSeconds','extra']) ||
      r.scheme !== 'exact' || r.network !== NETWORK || r.amount !== amount || r.asset !== XLM_SAC ||
      r.payTo !== payTo || r.maxTimeoutSeconds !== timeout || !keys(r.extra,['areFeesSponsored']) ||
      r.extra.areFeesSponsored !== true) refuse();
}
function observation(reply:ReplyEnvelope, intent:ScopedIntent): PayerObservation {
  if (reply.url !== intent.url || reply.redirected !== false ||
      typeof reply.bodyText !== 'string' || Buffer.byteLength(reply.bodyText,'utf8') > bodyLimit) refuse();
  const b:unknown = JSON.parse(reply.bodyText);
  if (!obj(b) || !obj(b.evidence)) refuse();
  const e = b.evidence;
  const signer = 'ed25519:' + Buffer.from(StrKey.decodeEd25519PublicKey(intent.agent)).toString('hex');
  if (e.account !== intent.account || !singleton(e.signedRuleIds,intent.ruleId) || !singleton(e.agentKeys,signer)) refuse();
  const common = { account:intent.account, signedRuleId:intent.ruleId };
  if (reply.status === 403 && intent.role === 'aboveCeiling' && reply.responseHeader === null &&
      keys(b,['error','reason','evidence']) && b.reason === 'unbounded_agent' && b.error === '403: unbounded agent' &&
      e.failedRuleId === intent.ruleId) {
    return Object.freeze({status:403,...common,error:'403: unbounded agent',reason:'unbounded_agent',failedRuleId:intent.ruleId,reportedTx:null});
  }
  if (reply.status !== 200 || intent.role !== 'capped' || e.failedRuleId !== null ||
      !keys(b,['resource','evidence']) || !obj(b.resource) || b.resource.item !== 'agent-report') refuse();
  const raw = smallHeader(reply.responseHeader);
  const decoded = decodePaymentResponseHeader(raw);
  if (encodePaymentResponseHeader(decoded) !== raw) refuse();
  const s:unknown = decoded;
  if (!obj(s) || Object.keys(s).some(k => !['success','transaction','network','payer','amount'].includes(k)) ||
      s.success !== true || s.network !== NETWORK || s.payer !== intent.account ||
      (Object.hasOwn(s,'amount') && s.amount !== amount) ||
      typeof s.transaction !== 'string' || s.transaction.length !== 64 || !/^[a-f0-9]{64}$/.test(s.transaction)) refuse();
  return Object.freeze({status:200,...common,item:'agent-report',reportedTx:s.transaction});
}
function eligible(p:PublicProposal, t:number): void {
  if (!Number.isSafeInteger(t) || t < p.issuedAtMs || t + timeout * 1000 >= p.expiresAtMs) refuse();
}
async function bounded<T>(ms:number, work:(signal:AbortSignal) => Promise<T>):Promise<T> {
  if (!Number.isSafeInteger(ms) || ms < 1) refuse();
  const controller = new AbortController();
  let timer:ReturnType<typeof setTimeout> | undefined;
  const stop = new Promise<never>((_,reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new Error('Deadline')); },ms);
  });
  try { return await Promise.race([stop,work(controller.signal)]); }
  finally { if (timer !== undefined) clearTimeout(timer); controller.abort(); }
}

export function createPayerAttempt(proposalWire:string, binding:PayerBinding, port:number, io:PayerPort, now:() => number = Date.now): () => Promise<PayerObservation> {
  // Only a supervisor-owned socket from listen(0,'127.0.0.1'); there is no URL argument.
  if (!Number.isInteger(port) || port < 1 || port > 65535) refuse();
  const url = 'http://127.0.0.1:' + String(port) + '/paid';
  const {role,runId,proposalSha256,account,agent,ruleId} = binding;
  let used = false;
  return async () => {
    if (used) throw new Error('Payer attempt already consumed');
    used = true;
    let submitted = false;
    try {
      const p = readProposal(proposalWire,now());
      if ((role !== 'capped' && role !== 'aboveCeiling') || account === XLM_SAC || !StrKey.isValidContract(account) ||
          !Number.isInteger(ruleId) || ruleId < 0 || ruleId > 0xffffffff ||
          p.runId !== runId || await proposalFingerprint(p) !== proposalSha256 ||
          agent !== (role === 'capped' ? p.cappedAgent : p.aboveCeilingAgent)) refuse();
      const start = now();
      eligible(p,start);
      const challenge = await bounded(10000,s => io.getChallenge(url,s));
      offer(challenge,url,p.payTo);
      const dispatch = now();
      if (dispatch < start || dispatch >= start + 10000) refuse();
      eligible(p,dispatch);
      // No absolute-expiry or fee extension exists on this merchant's pinned challenge. Unknown
      // variants are rejected wholesale. The trusted port must enforce the *actual* estimated fee,
      // scoped rule, exact intent, timeout and no-redirect/no-retry policy before release.
      const deadlineMs = Math.min(p.expiresAtMs,start + timeout * 1000);
      const intent:ScopedIntent = Object.freeze({url,account,agent,ruleId,role,runId,network:NETWORK,asset:XLM_SAC,payTo:p.payTo,
        amount,maxTimeoutSeconds:timeout,areFeesSponsored:true,maxFacilitatorFeeStroops:2000000,deadlineMs});
      submitted = true;
      const reply = await bounded(deadlineMs-dispatch,s => io.submitScopedOnce(intent,s));
      const done = now();
      if (!Number.isSafeInteger(done) || done < dispatch || done >= deadlineMs) refuse();
      return observation(reply,intent);
    } catch {
      if (submitted) throw new Error('Payer outcome unconfirmed; do not retry');
      return refuse();
    }
  };
}
