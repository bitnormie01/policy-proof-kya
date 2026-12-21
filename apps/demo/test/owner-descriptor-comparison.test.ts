import assert from 'node:assert/strict';
import { Address, StrKey, xdr } from '@stellar/stellar-sdk';
import { WEBAUTHN_VERIFIER } from '@ppkya/verifier';
import { createOwnerDescriptorComparison } from '../src/owner-descriptor-comparison.js';

const v=xdr.ScVal.scvSymbol('External');
const key=(point:number,id:number,first=4,credLen=16)=>{
 const data=Buffer.alloc(65+credLen,point);data[0]=first;data.fill(id,65);return xdr.ScVal.scvBytes(data);
};
const desc=(k:xdr.ScVal, verifier=WEBAUTHN_VERIFIER)=>xdr.ScVal.scvVec([v,Address.fromString(verifier).toScVal(),k]);
const A=desc(key(1,1)),B=desc(key(2,2)),birth={capped:A,aboveCeiling:B};
import { it } from 'vitest';

it('compares exact descriptors within one reader, rejects shared points and honors cancellation', () => {
  const stop=new AbortController();
  const x=createOwnerDescriptorComparison(birth,stop.signal);
  assert.equal(x.kind,'offline/native-descriptor-comparison-only');
  assert.equal(x.compare('capped',A),x.compare('capped',desc(key(1,1))));
  assert.notEqual(x.compare('capped',A),x.compare('aboveCeiling',B));
  const y=createOwnerDescriptorComparison(birth,stop.signal);
  assert.notEqual(x.compare('capped',A),y.compare('capped',A));
  assert.throws(()=>x.compare('capped',B));
  assert.throws(()=>x.compare('capped',desc(key(1,3))));
  assert.throws(()=>x.compare('capped',desc(key(1,1),StrKey.encodeContract(Buffer.alloc(32,7)))));
  assert.throws(()=>createOwnerDescriptorComparison({...birth,aboveCeiling:desc(key(1,2))},stop.signal));
  assert.throws(()=>createOwnerDescriptorComparison({...birth,aboveCeiling:desc(key(2,1))},stop.signal));
  assert.throws(()=>createOwnerDescriptorComparison({...birth,aboveCeiling:desc(key(2,2,3))},stop.signal));
  assert.throws(()=>createOwnerDescriptorComparison({...birth,aboveCeiling:desc(key(2,2,4,0))},stop.signal));
  assert.throws(()=>createOwnerDescriptorComparison({...birth,aboveCeiling:desc(key(2,2,4,192))},stop.signal));
  x.close();assert.throws(()=>x.compare('capped',A));
  stop.abort();assert.throws(()=>y.compare('aboveCeiling',B));
  assert.throws(()=>createOwnerDescriptorComparison(birth,stop.signal));
});

