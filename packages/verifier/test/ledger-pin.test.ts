import { xdr } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { pinReadsAtLedger, type RpcLike } from '../src/index';
import { readRules } from '../src/rules';

const tip = 741;
function fixture(patch: Partial<RpcLike> = {}): RpcLike {
  return {
    latestLedger: async () => tip,
    readInstance: async () => ({wasmHash:'a'.repeat(64),count:1,nextId:1,ledger:tip}),
    simulateRead: async () => ({ok:true,retval:42,latestLedger:tip}),
    ...patch,
  };
}
const refuses = 'Read did not match pinned ledger';

describe('strict same-ledger read adapter', () => {
  it('preserves results and forwards read arguments unchanged', async () => {
    const io = fixture();
    const simulate = vi.spyOn(io,'simulateRead');
    const read = pinReadsAtLedger(io,tip);
    expect(Object.isFrozen(read)).toBe(true);
    await expect(read.latestLedger()).resolves.toBe(tip);
    await expect(read.readInstance('owned account')).resolves.toMatchObject({ledger:tip});
    const args = [xdr.ScVal.scvU32(0)];
    await expect(read.simulateRead('owned account','read',args)).resolves.toEqual({ok:true,retval:42,latestLedger:tip});
    expect(simulate).toHaveBeenCalledWith('owned account','read',args);
  });

  it.each([0,-1,1.5,Infinity,0x100000000])('rejects invalid pinned ledger %s',bad => {
    expect(() => pinReadsAtLedger(fixture(),bad)).toThrow(refuses);
  });

  it('rejects later or older tips, and absence without ledger metadata',async () => {
    const empty = pinReadsAtLedger(fixture({latestLedger:async () => tip+1,readInstance:async () => null}),tip);
    await expect(empty.latestLedger()).rejects.toThrow(refuses);
    await expect(empty.readInstance('owned account')).rejects.toThrow(refuses);
    const older = pinReadsAtLedger(fixture({readInstance:async () => ({wasmHash:'',count:0,nextId:0,ledger:tip-1})}),tip);
    await expect(older.readInstance('owned account')).rejects.toThrow(refuses);
  });

  it('refuses a stale or unpinned hole rather than counting an incomplete scan as complete',async () => {
    for (const given of [tip-1,tip+1,undefined]) {
      const io = fixture({simulateRead:async () => ({ok:false,error:'Error(Contract, #3000)',latestLedger:given})});
      await expect(readRules(pinReadsAtLedger(io,tip),'owned account',1)).rejects.toThrow(refuses);
    }
    const pinned = fixture({simulateRead:async () => ({ok:false,error:'Error(Contract, #3000)',latestLedger:tip})});
    await expect(readRules(pinReadsAtLedger(pinned,tip),'owned account',1)).resolves.toEqual({complete:true,rules:[]});
  });
});
