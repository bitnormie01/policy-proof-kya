import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { xdr } from '@stellar/stellar-sdk';
import { createRpc, decodeInstance } from '../src/rpc';
import { VerifierUnavailableError } from '../src/errors';
import { ACCOUNT_WASM_HASH } from '../src/constants';

function instance(entries: Array<[string, number]>): xdr.ScVal {
  return xdr.ScVal.scvContractInstance(new xdr.ScContractInstance({
    executable: xdr.ContractExecutable.contractExecutableWasm(Buffer.from(ACCOUNT_WASM_HASH, 'hex')),
    storage: entries.map(([name, n]) => new xdr.ScMapEntry({
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name)]), val: xdr.ScVal.scvU32(n),
    })),
  }));
}

describe('decodeInstance', () => {
  it('reads the wasm hash, NextId and Count', () => {
    expect(decodeInstance(instance([['NextId', 3], ['Count', 2]]), 500)).toEqual({
      wasmHash: ACCOUNT_WASM_HASH, nextId: 3, count: 2, ledger: 500,
    });
  });
  it('leaves NextId and Count null when they are absent', () => {
    expect(decodeInstance(instance([]), 9)).toEqual({ wasmHash: ACCOUNT_WASM_HASH, nextId: null, count: null, ledger: 9 });
  });
  it('returns null for a value that is not a contract instance', () => {
    expect(decodeInstance(xdr.ScVal.scvU32(1), 1)).toBeNull();
  });
});

describe('createRpc', () => {
  let server: Server;
  let url = '';
  beforeAll(async () => {
    server = createServer(() => { /* never answers */ });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });
  it('throws VerifierUnavailableError when a call runs past the timeout', async () => {
    await expect(createRpc(url, 100).latestLedger()).rejects.toBeInstanceOf(VerifierUnavailableError);
  });
  it('returns null for an address that is not a contract, without a network call', async () => {
    await expect(createRpc(url, 100).readInstance('GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF')).resolves.toBeNull();
  });
});
