import { once } from 'node:events';
import { createServer, type RequestListener, type Server } from 'node:http';
import { describe, expect, it } from 'vitest';
import { createOwnedChallengeReader } from '../src/payer-loopback.js';

const refused = 'Owned merchant challenge read refused';
const marker = 'YQ=='; // Inert bytes, not a real challenge or any authorization material.

async function withServer(fn: RequestListener, check:(server:Server, url:string)=>Promise<void>, host='127.0.0.1') {
  const server = createServer(fn);
  server.listen(0,host);
  await once(server,'listening');
  try {
    const a = server.address();
    if (!a || typeof a === 'string') throw new Error('No test address');
    await check(server,'http://127.0.0.1:'+String(a.port)+'/paid');
  } finally {
    await new Promise<void>(resolve=>{server.close(()=>resolve()); server.closeAllConnections();});
  }
}

describe('owned loopback challenge GET; no auth or payment', () => {
  it('reads exactly one header from the exact named method, listener and path', async () => {
    const seen: unknown[]=[];
    await withServer((req,res)=>{
      seen.push([req.method,req.url,req.headers.host,req.headers.accept,req.headers.authorization,req.headers['payment-signature']]);
      res.writeHead(402, {'Payment-Required':marker}); res.end('ignored');
    }, async (srv,url)=>{
      const result=await createOwnedChallengeReader(srv)(url,new AbortController().signal);
      expect(result).toStrictEqual({status:402,url,redirected:false,requiredHeader:marker});
      expect(Object.isFrozen(result)).toBe(true);
      expect(seen).toStrictEqual([['GET','/paid',new URL(url).host,'application/json',undefined,undefined]]);
    });
  });
  it('refuses an inactive or closed listener',async () => {
    expect(()=>createOwnedChallengeReader(createServer())).toThrow(refused);
    await withServer((_req,res)=>res.end(), async (srv,url)=>{
      const read=createOwnedChallengeReader(srv);
      await new Promise<void>(resolve=>srv.close(()=>resolve()));
      await expect(read(url,new AbortController().signal)).rejects.toThrow(refused);
    });
  });
  it('rejects URL alternatives without contacting the listener',async () => {
    let seen=0;
    await withServer((_req,res)=>{seen++;res.end();}, async (srv,url)=>{
      const read=createOwnedChallengeReader(srv);
      for (const wrong of [url+'?extra=true',url+'/',url+'#x',url.replace('127.0.0.1','localhost'),url.replace('http:','https:'),'http://127.0.0.1:1/paid']) {
        await expect(read(wrong,new AbortController().signal)).rejects.toThrow(refused);
      }
      expect(seen).toBe(0);
    });
  });
  it('does not follow an HTTP redirect or treat a different status as a challenge',async () => {
    let count=0;
    await withServer((req,res)=>{
      count++;
      if (count===1) {res.writeHead(307,{Location:'/not-allowed'}); res.end(); return;}
      res.writeHead(200,{'Payment-Required':marker}); res.end(req.url);
    }, async (srv,url)=>{
      const read=createOwnedChallengeReader(srv);
      await expect(read(url,new AbortController().signal)).rejects.toThrow(refused);
      expect(count).toBe(1);
      await expect(read(url,new AbortController().signal)).rejects.toThrow(refused);
      expect(count).toBe(2);
    });
  });
  it('fails closed on a missing, duplicate, orphan settlement, oversized value or oversized header block',async () => {
    const wire: Record<string,string|string[]>[]=[
      {}, {'Payment-Required':[marker,marker]}, {'Payment-Required':marker,'Payment-Response':marker},
      {'Payment-Required':'A'.repeat(8193)}, {'Payment-Required':marker, 'X-Oversize':'A'.repeat(13000)},
    ];
    await withServer((_req,res)=>{res.writeHead(402,wire.shift() ?? {});res.end();}, async (srv,url)=>{
      const read=createOwnedChallengeReader(srv);
      for (let i=0;i<5;i++) await expect(read(url,new AbortController().signal)).rejects.toThrow(refused);
      expect(wire).toHaveLength(0);
    });
  });
  it('aborts before connection or while waiting and does not initiate a second request',async () => {
    let count=0;
    let entered=()=>{};
    const waiting=new Promise<void>(resolve=>{entered=resolve;});
    await withServer(()=>{count++; entered();},async (srv,url)=>{
      const read=createOwnedChallengeReader(srv);
      const first=new AbortController(); first.abort('ignore this private reason');
      await expect(read(url,first.signal)).rejects.toThrow(refused);
      expect(count).toBe(0);
      const second=new AbortController();
      const p=expect(read(url,second.signal)).rejects.toThrow(refused);
      await waiting; second.abort('ignore this private reason'); await p;
      expect(count).toBe(1);
    });
  });
});
