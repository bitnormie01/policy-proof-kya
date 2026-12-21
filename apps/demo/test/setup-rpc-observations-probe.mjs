import ts from 'typescript';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Address, StrKey, hash, rpc, xdr } from '@stellar/stellar-sdk';
import { ACCOUNT_WASM_HASH } from '@ppkya/verifier';
import { NETWORK, TESTNET_PASSPHRASE } from '../src/config.ts';
import { proposalFingerprint, proposalText, setupReceiptText } from '../src/packets.ts';
const src=readFileSync(new URL('../src/setup-rpc-observations.ts',import.meta.url),'utf8');
let fakeCalls = [];
const mock = (passphrase) => ({
 httpClient: { defaults: {maxRedirects:9} },
 async getNetwork(){assert.equal(this.httpClient.defaults.maxRedirects,0);assert.equal(this.httpClient.defaults.maxContentLength,524288);fakeCalls.push('network');return {passphrase}},
 async getTransaction(h){fakeCalls.push(h);return {status:rpc.Api.GetTransactionStatus.NOT_FOUND,txHash:h}},
});
globalThis.__receiptOnlyFixtureRpc = mock(TESTNET_PASSPHRASE);
const proofSource = src.replace('new rpc.Server(TESTNET_RPC_URL,{allowHttp:false,timeout:5000})','globalThis.__receiptOnlyFixtureRpc');
assert.notEqual(proofSource, src);
let js=ts.transpileModule(proofSource+'\nexport {birth,admin,observe};', {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
js=js.replace(/from ['"]([^'"]+)['"]/g,(_,id)=>'from '+JSON.stringify(id.startsWith('./')?new URL('../src/'+id.slice(2).replace(/\.js$/,'.ts'),import.meta.url).href:import.meta.resolve(id)));
const api=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
let cases=0;
const G=(n)=>StrKey.encodeEd25519PublicKey(Buffer.alloc(32,n));
const C=(n)=>StrKey.encodeContract(Buffer.alloc(32,n));
const addr=(s)=>Address.fromString(s).toScAddress();
const start=Date.now()-1000, expiry=start+60000;
const prop={version:1,network:NETWORK,runId:'1'.repeat(32),issuedAtMs:start,expiresAtMs:expiry,payTo:G(1),cappedAgent:G(2),aboveCeilingAgent:G(3)};
const propWire=proposalText(prop);
const pin={runId:prop.runId,proposalSha256:await proposalFingerprint(prop),feeSource:G(4)};
const rr={version:1,network:NETWORK,runId:pin.runId,proposalSha256:pin.proposalSha256,
 capped:{account:C(6),deployTx:'1'.repeat(64),adminTx:'2'.repeat(64)},aboveCeiling:{account:C(7),deployTx:'3'.repeat(64),adminTx:'4'.repeat(64)}};
const rec=setupReceiptText(rr);
for (const [pw,rw,pn] of [
  [propWire+' ',rec,pin],
  [propWire,rec+' ',pin],
  [propWire,rec,{...pin,runId:'2'.repeat(32)}],
  [propWire,rec,{...pin,proposalSha256:'a'.repeat(64)}],
  [propWire,rec,{...pin,feeSource:prop.payTo}],
  [propWire,rec,{...pin,feeSource:'wrong-source'}],
  [propWire,setupReceiptText({...rr,capped:{...rr.capped,deployTx:rr.capped.adminTx}}),pin],
]) {
 await assert.rejects(api.readOfficialSetupObservations(pw,rw,pn)); assert.deepEqual(fakeCalls,[]); cases++;
}
globalThis.__receiptOnlyFixtureRpc = mock('wrong network');
await assert.rejects(api.readOfficialSetupObservations(propWire,rec,pin)); assert.deepEqual(fakeCalls,['network']); cases++;
fakeCalls=[]; globalThis.__receiptOnlyFixtureRpc = mock(TESTNET_PASSPHRASE);
await assert.rejects(api.readOfficialSetupObservations(propWire,rec,pin)); assert.deepEqual(fakeCalls,['network',rr.capped.deployTx]); cases++;
const pre=xdr.ContractIdPreimage.contractIdPreimageFromAddress(new xdr.ContractIdPreimageFromAddress({
 address:addr(pin.feeSource),salt:Buffer.alloc(32,17),
}));
const target=Address.contract(hash(xdr.HashIdPreimage.envelopeTypeContractId(new xdr.HashIdPreimageContractId({
 networkId:hash(Buffer.from(TESTNET_PASSPHRASE)),contractIdPreimage:pre,
})).toXdr())).toString();
const exe=xdr.ContractExecutable.contractExecutableWasm(Buffer.from(ACCOUNT_WASM_HASH,'hex'));
const args={contractIdPreimage:pre,executable:exe,constructorArgs:[xdr.ScVal.scvVec([xdr.ScVal.scvVoid()]),xdr.ScVal.scvMap([])]};
const func=(patch)=>xdr.HostFunction.hostFunctionTypeCreateContractV2(new xdr.CreateContractArgsV2({...args,...patch}));
const ret=new Address(target).toScVal();
api.birth({type:'invokeHostFunction',func:func({})},ret,target,pin.feeSource);cases++;
for(const run of [
 ()=>api.birth({func:func({})},ret,target,G(8)),
 ()=>api.birth({func:func({executable:xdr.ContractExecutable.contractExecutableWasm(Buffer.alloc(32,5))})},ret,target,pin.feeSource),
 ()=>api.birth({func:func({})},new Address(C(3)).toScVal(),target,pin.feeSource),
 ()=>api.birth({func:func({constructorArgs:[xdr.ScVal.scvVec([]),xdr.ScVal.scvMap([])]})},ret,target,pin.feeSource),
]) {assert.throws(run);cases++;}
const call=new xdr.InvokeContractArgs({contractAddress:addr(target),functionName:'add_context_rule',args:Array.from({length:5},()=>xdr.ScVal.scvVoid())});
const fn=xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call);
const root=new xdr.SorobanAuthorizedInvocation({function:fn,subInvocations:[]});
const fakeSignatureShape = xdr.ScVal.scvMap([]); // No ownership/UV proof; never signed.
const creds=new xdr.SorobanAddressCredentials({address:addr(target),nonce:1n,signatureExpirationLedger:50,signature:fakeSignatureShape});
const op={func:xdr.HostFunction.hostFunctionTypeInvokeContract(call),auth:[new xdr.SorobanAuthorizationEntry({
 credentials:xdr.SorobanCredentials.sorobanCredentialsAddress(creds),rootInvocation:root,
})]};
const ruleId=(id)=>xdr.ScVal.scvMap([new xdr.ScMapEntry({key:xdr.ScVal.scvSymbol('id'),val:xdr.ScVal.scvU32(id)})]);
api.admin(op,ruleId(7),target,40);cases++;
for(const run of [
 ()=>api.admin(op,xdr.ScVal.scvU32(7),target,40),
 ()=>api.admin(op,ruleId(256),target,40),
 ()=>api.admin(op,ruleId(7),target,51),
 ()=>api.admin(op,ruleId(7),C(99),40),
 ()=>api.admin({...op,auth:[]},ruleId(7),target,40),
]){assert.throws(run);cases++;}
console.log({cases, scope:'offline synthetic shape and fail-closed reads only; no signatures, credentials or network'});
