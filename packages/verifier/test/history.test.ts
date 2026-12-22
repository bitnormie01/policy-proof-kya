import { Account, Address, Asset, Keypair, Networks, Operation, TransactionBuilder, hash, StrKey, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { ACCOUNT_WASM_HASH, READ_SOURCE_ACCOUNT, XLM_SAC } from '../src/constants';
import { createdContract, extendHistory, openHistory, type HistorySource, type Scan } from '../src/history';

const ACCOUNT = 'CC4MVWB4GU2M7HALDMBSIUEY5NDH6POS7AM7FUKPCMYFISTHLM7WJKKR';
const SPENDER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 5)).publicKey();
const CREATED_BY = 'ab'.repeat(32);

interface World { oldest: number; scans: Scan[]; allowance: bigint; wasmHash: string; contractId: string; asked: Array<[number, number]> }

function source(over: Partial<World> = {}): { world: World; api: HistorySource } {
  const world: World = {
    oldest: 100, scans: [], allowance: 0n, wasmHash: ACCOUNT_WASM_HASH, contractId: ACCOUNT, asked: [], ...over,
  };
  const api: HistorySource = {
    oldestLedger: async () => world.oldest,
    creation: async () => ({ contractId: world.contractId, wasmHash: world.wasmHash, ledger: 500 }),
    scan: async (_a, _b, from, to) => {
      world.asked.push([from, to]);
      return world.scans.shift() ?? { upgraded: false, spenders: [], scannedTo: to };
    },
    allowance: async () => world.allowance,
  };
  return { world, api };
}

const open = (api: HistorySource) => openHistory(api, ACCOUNT, XLM_SAC, CREATED_BY);

describe('account history', () => {
  it('follows an account from its creation and then only reads what is new', async () => {
    const { world, api } = source();
    const first = await open(api);
    if (!first.ok) throw new Error(first.detail);
    expect(first.record.checkedTo).toBe(500);
    expect(await extendHistory(api, first.record, 900)).toMatchObject({ ok: true, record: { checkedTo: 900 } });
    expect(world.asked).toEqual([[500, 500], [501, 900]]);
  });

  it('refuses a transaction that created something else or from other code', async () => {
    expect(await open(source({ contractId: XLM_SAC }).api)).toMatchObject({ ok: false, detail: expect.stringContaining('different') });
    expect(await open(source({ wasmHash: '00'.repeat(32) }).api)).toMatchObject({ ok: false });
  });

  it('refuses once the code has been replaced, and stays refused', async () => {
    const { api } = source({ scans: [{ upgraded: true, spenders: [], scannedTo: 500 }] });
    const result = await open(api);
    expect(result).toMatchObject({ ok: false, detail: expect.stringContaining('replaced') });
    if (result.ok || !result.record) throw new Error('expected a tainted record');
    expect(await extendHistory(api, result.record, 600)).toMatchObject({ ok: false });
  });

  it('refuses while an earlier approval still allows anything, and accepts once it does not', async () => {
    const { world, api } = source({ allowance: 5n, scans: [{ upgraded: false, spenders: [SPENDER], scannedTo: 500 }] });
    const result = await open(api);
    expect(result).toMatchObject({ ok: false, detail: expect.stringContaining(SPENDER) });
    if (result.ok || !result.record) throw new Error('expected a record');
    world.allowance = 0n;
    expect(await extendHistory(api, result.record, 600)).toMatchObject({ ok: true });
  });

  it('refuses when events are gone or cannot be read far enough', async () => {
    expect(await open(source({ oldest: 501 }).api)).toMatchObject({ ok: false, detail: expect.stringContaining('older') });
    expect(await open(source({ scans: [{ upgraded: false, spenders: [], scannedTo: 499 }] }).api))
      .toMatchObject({ ok: false, detail: expect.stringContaining('could not be read') });
  });
});

describe('createdContract', () => {
  const envelope = (operation: xdr.Operation) =>
    new TransactionBuilder(new Account(READ_SOURCE_ACCOUNT, '0'), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(operation).setTimeout(30).build().toXDR();

  it('computes the address a creation operation produces', () => {
    const deployer = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 2)).publicKey();
    const salt = Buffer.alloc(32, 9);
    const made = createdContract(envelope(Operation.createCustomContract({
      address: new Address(deployer), wasmHash: Buffer.from(ACCOUNT_WASM_HASH, 'hex'), salt, constructorArgs: [],
    })));
    const preimage = xdr.HashIdPreimage.envelopeTypeContractId(new xdr.HashIdPreimageContractId({
      networkId: hash(Buffer.from(Networks.TESTNET)),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({ address: new Address(deployer).toScAddress(), salt }),
      ),
    }));
    expect(made).toEqual({ contractId: StrKey.encodeContract(hash(preimage.toXdr())), wasmHash: ACCOUNT_WASM_HASH });
  });

  it('returns null for a transaction that creates nothing', () => {
    expect(createdContract(envelope(Operation.changeTrust({ asset: new Asset('AB', SPENDER) })))).toBeNull();
  });
});
