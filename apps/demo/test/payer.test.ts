import { StrKey } from '@stellar/stellar-sdk';
import { encodePaymentRequiredHeader, encodePaymentResponseHeader } from '@x402/core/http';
import { describe,expect,it,vi } from 'vitest';
import { NETWORK, XLM_SAC } from '../src/config.js';
import { proposalFingerprint, proposalText } from '../src/packets.js';
import { createPayerAttempt, type ChallengeEnvelope, type PayerBinding, type PayerPort, type PayerRole, type ReplyEnvelope, type ScopedIntent } from '../src/payer.js';

const addr = (n:number) => StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(n));
const contract = (n:number) => StrKey.encodeContract(new Uint8Array(32).fill(n));
const start = 1000000;
const port = 54321;
const url = 'http://127.0.0.1:54321/paid';
const p = {version:1 as const,network:NETWORK,issuedAtMs:start,expiresAtMs:start+1800000,
  runId:'a'.repeat(32),payTo:addr(1),cappedAgent:addr(2),aboveCeilingAgent:addr(3)} as const;
function challenge(): Parameters<typeof encodePaymentRequiredHeader>[0] {
  return {x402Version:2,error:'Payment required',resource:{url,description:'Agent report (0.1 XLM)',mimeType:'application/json'},
    accepts:[{scheme:'exact',network:NETWORK,amount:'1000000',asset:XLM_SAC,payTo:p.payTo,maxTimeoutSeconds:300,extra:{areFeesSponsored:true}}]};
}
function header(x:unknown):string { return Buffer.from(JSON.stringify(x)).toString('base64'); }
async function setup(role:PayerRole='capped') {
  const binding:PayerBinding = {role,runId:p.runId,proposalSha256:await proposalFingerprint(p),account:contract(role==='capped'?4:5),
    agent:role==='capped'?p.cappedAgent:p.aboveCeilingAgent,ruleId:7};
  let time=start;
  const request:ChallengeEnvelope={url,status:402,redirected:false,requiredHeader:encodePaymentRequiredHeader(challenge())};
  const evidence = {account:binding.account,signedRuleIds:[binding.ruleId],agentKeys:['ed25519:'+Buffer.from(StrKey.decodeEd25519PublicKey(binding.agent)).toString('hex')],
    failedRuleId:role==='capped'?null:binding.ruleId};
  const claimed='a'.repeat(64);
  const reply:ReplyEnvelope = role==='capped'
    ? {url,status:200,redirected:false,responseHeader:encodePaymentResponseHeader({success:true,transaction:claimed,payer:binding.account,network:NETWORK}),
      bodyText:JSON.stringify({resource:{item:'agent-report',servedAt:'fixture'},evidence})}
    : {url,status:403,redirected:false,responseHeader:null,bodyText:JSON.stringify({error:'403: unbounded agent',reason:'unbounded_agent',evidence})};
  const io={getChallenge:vi.fn(async (_url:string,_signal:AbortSignal):Promise<ChallengeEnvelope> => {void _url;void _signal;return request;}),
    submitScopedOnce:vi.fn(async (_intent:ScopedIntent,_signal:AbortSignal):Promise<ReplyEnvelope> => {void _intent;void _signal;return reply;})};
  const attempt = (b:PayerBinding=binding,pt:number=port,transport:PayerPort=io) => createPayerAttempt(proposalText(p),b,pt,transport,() => time);
  return {binding,request,reply,io,attempt,claimed,evidence,setTime:(value:number) => {time=value;}};
}

describe('offline owned payer boundary; fixture observations are not live evidence',() => {
  it('passes only the checked immutable intent; never returns payment headers or auth data',async () => {
    const f=await setup(); const run=f.attempt(); const observation=await run();
    expect(observation).toStrictEqual({status:200,account:f.binding.account,signedRuleId:7,item:'agent-report',reportedTx:f.claimed});
    expect(f.io.getChallenge.mock.calls[0]?.[0]).toBe(url);
    const intent=f.io.submitScopedOnce.mock.calls[0]?.[0];
    expect(Object.isFrozen(intent)).toBe(true);
    expect(intent).toStrictEqual({url,account:f.binding.account,agent:f.binding.agent,ruleId:7,role:'capped',runId:p.runId,network:NETWORK,
      asset:XLM_SAC,payTo:p.payTo,amount:'1000000',maxTimeoutSeconds:300,areFeesSponsored:true,maxFacilitatorFeeStroops:2000000,deadlineMs:start+300000});
    await expect(run()).rejects.toThrow('already consumed');
    expect(f.io.submitScopedOnce).toHaveBeenCalledTimes(1);
  });
  it('preserves the unchanged denial wording, rule and absence of a reported settlement',async () => {
    const f=await setup('aboveCeiling');
    await expect(f.attempt()()).resolves.toStrictEqual({status:403,account:f.binding.account,signedRuleId:7,
      error:'403: unbounded agent',reason:'unbounded_agent',failedRuleId:7,reportedTx:null});
  });
  it('does not dispatch a different offer, unknown fee, absolute expiry or extension',async () => {
    const base=challenge(), r=base.accepts[0]; if (!r) throw new Error('missing fixture');
    const variants:unknown[]=[
      {...base,x402Version:1},{...base,extensions:{}},{...base,error:'retry'},{...base,accepts:[]},{...base,accepts:[r,r]},
      {...base,resource:{...base.resource,url:url+'?token=changed'}},{...base,resource:{...base.resource,mimeType:'text/html'}},
      ...[{scheme:'other'},{network:'stellar:pubnet'},{asset:contract(8)},{payTo:addr(9)},{amount:'01000000'},{amount:'1000001'},
        {maxTimeoutSeconds:0},{maxTimeoutSeconds:301},{expiresAt:100},{extra:{areFeesSponsored:false}},
        {extra:{areFeesSponsored:true,maxFeeStroops:100}},{extra:{areFeesSponsored:true,paymentFlow:'upfront'}}]
        .map(change=>({...base,accepts:[{...r,...change}]})),
    ];
    for (const bad of variants) {
      const f=await setup(); f.io.getChallenge.mockResolvedValue({...f.request,requiredHeader:header(bad)});
      await expect(f.attempt()()).rejects.toThrow('Payer checks refused');
      expect(f.io.submitScopedOnce).not.toHaveBeenCalled();
    }
  });
  it('rejects malformed, duplicate-field, oversize and missing wire headers',async () => {
    const duplicate=Buffer.from(JSON.stringify(challenge()).replace('"x402Version":2','"x402Version":1,"x402Version":2')).toString('base64');
    for (const bad of [null,'','not base64!',duplicate,'A'.repeat(8193)]) {
      const f=await setup(); f.io.getChallenge.mockResolvedValue({...f.request,requiredHeader:bad});
      await expect(f.attempt()()).rejects.toThrow('Payer checks refused'); expect(f.io.submitScopedOnce).not.toHaveBeenCalled();
    }
  });
  it('requires a fixed literal loopback endpoint and a real 402 before dispatch',async () => {
    const f=await setup();
    for (const pt of [0,65536,NaN,1.5]) expect(()=>f.attempt(f.binding,pt)).toThrow('Payer checks refused');
    for (const patch of [{status:200},{redirected:true},{url:'http://localhost:54321/paid'},{url:url+'/'},{url:'https://example.invalid/paid'}]) {
      f.io.getChallenge.mockResolvedValue({...f.request,...patch});
      await expect(f.attempt()()).rejects.toThrow('Payer checks refused');
    }
    expect(f.io.submitScopedOnce).not.toHaveBeenCalled();
  });
  it('binds the independently supplied role, agent key, run and fingerprint before any IO',async () => {
    const f=await setup();
    for (const patch of [{role:'aboveCeiling' as const},{agent:addr(10)},{account:p.payTo},{account:XLM_SAC},{ruleId:-1},
      {ruleId:1.5},{runId:'b'.repeat(32)},{proposalSha256:'c'.repeat(64)}]) {
      await expect(f.attempt({...f.binding,...patch})()).rejects.toThrow('Payer checks refused');
    }
    expect(f.io.getChallenge).not.toHaveBeenCalled(); expect(f.io.submitScopedOnce).not.toHaveBeenCalled();
  });
  it('requires enough remaining session life and rechecks time after the challenge',async () => {
    const f=await setup(); f.setTime(p.expiresAtMs-300000);
    await expect(f.attempt()()).rejects.toThrow('Payer checks refused');
    expect(f.io.getChallenge).not.toHaveBeenCalled();
    f.setTime(start); f.io.getChallenge.mockImplementation(async()=>{f.setTime(start+10000);return f.request;});
    await expect(f.attempt()()).rejects.toThrow('Payer checks refused');
    expect(f.io.submitScopedOnce).not.toHaveBeenCalled();
  });
  it('bounds a hung read, consumes the attempt and does not release a payment',async () => {
    vi.useFakeTimers();
    try {
      const f=await setup(); let entered!:()=>void;
      const reading=new Promise<void>(r=>{entered=r;});
      f.io.getChallenge.mockImplementation(()=>{entered();return new Promise(()=>{});});
      const attempt=f.attempt(); const check=expect(attempt()).rejects.toThrow('Payer checks refused');
      await reading; await vi.advanceTimersByTimeAsync(10000); await check;
      expect(f.io.getChallenge.mock.calls[0]?.[1].aborted).toBe(true);
      expect(f.io.submitScopedOnce).not.toHaveBeenCalled(); await expect(attempt()).rejects.toThrow('already consumed');
    } finally {vi.useRealTimers();}
  });
  it('treats ambiguous dispatch or a late reply as unconfirmed and never retries',async () => {
    for (const late of [true,false]) {
      const f=await setup(); f.io.submitScopedOnce.mockImplementation(async()=>{
        if (!late) throw new Error('private remote detail');
        f.setTime(start+300000);return f.reply;
      });
      const run=f.attempt(); await expect(run()).rejects.toThrow(/^Payer outcome unconfirmed; do not retry$/);
      await expect(run()).rejects.toThrow('already consumed'); expect(f.io.submitScopedOnce).toHaveBeenCalledTimes(1);
    }
  });
  it('never translates an unrelated response, failed settlement, changed payer or wrong rule into an observation',async () => {
    const f=await setup(); const b={resource:{item:'agent-report'},evidence:f.evidence};
    const ok={success:true,transaction:f.claimed,payer:f.binding.account,network:NETWORK};
    for (const patch of [{status:503},{url:url+'/other'},{redirected:true},{responseHeader:null},{responseHeader:header({...ok,success:false})},
      {responseHeader:header({...ok,transaction:'pending'})},{responseHeader:header({...ok,payer:contract(12)})},{responseHeader:header({...ok,network:'stellar:pubnet'})},
      {responseHeader:header({...ok,amount:'2'})},{bodyText:' '.repeat(65537)},{bodyText:'{'},{bodyText:JSON.stringify({...b,evidence:{...f.evidence,signedRuleIds:[8]}})},
      {bodyText:JSON.stringify({...b,evidence:{...f.evidence,agentKeys:[]}})}]) {
      f.io.submitScopedOnce.mockResolvedValue({...f.reply,...patch}); await expect(f.attempt()()).rejects.toThrow('outcome unconfirmed');
    }
  });
  it('rejects any settlement header, different failure reason or wrong failed rule on a denial',async () => {
    const f=await setup('aboveCeiling'); const b={error:'403: unbounded agent',reason:'unbounded_agent',evidence:f.evidence};
    for (const patch of [{responseHeader:''},{responseHeader:header({success:false})},{bodyText:JSON.stringify({...b,reason:'no_human_owner'})},
      {bodyText:JSON.stringify({...b,evidence:{...f.evidence,failedRuleId:4}})}]) {
      f.io.submitScopedOnce.mockResolvedValue({...f.reply,...patch}); await expect(f.attempt()()).rejects.toThrow('outcome unconfirmed');
    }
  });
});
