// Testnet plumbing: fund throwaway accounts, simulate, submit and read back.
import { randomBytes } from 'node:crypto';
import {
  Account, Address, Asset, BASE_FEE, Contract, Keypair, Operation, TransactionBuilder, rpc, xdr,
} from '@stellar/stellar-sdk';
import { DEFAULT_RPC_URL, NETWORK_PASSPHRASE, READ_SOURCE_ACCOUNT, XLM_SAC } from '@ppkya/verifier';

const FRIENDBOT_URL = 'https://friendbot.stellar.org';

export const server = new rpc.Server(DEFAULT_RPC_URL);
export const explorer = (kind: 'tx' | 'contract' | 'account', id: string): string =>
  `https://stellar.expert/explorer/testnet/${kind}/${id}`;

export async function fundedKeypair(): Promise<Keypair> {
  const key = Keypair.random();
  const res = await fetch(`${FRIENDBOT_URL}/?addr=${key.publicKey()}`);
  if (!res.ok) throw new Error(`Friendbot refused to fund ${key.publicKey()}: HTTP ${res.status}`);
  return key;
}

export function buildTx(source: Account, operation: xdr.Operation, fee: string = BASE_FEE) {
  return new TransactionBuilder(source, { fee, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(operation)
    .setTimeout(180)
    .build();
}

export async function simulate(operation: xdr.Operation): Promise<rpc.Api.SimulateTransactionSuccessResponse> {
  const sim = await server.simulateTransaction(buildTx(new Account(READ_SOURCE_ACCOUNT, '0'), operation));
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return sim;
}

export interface Sent { hash: string; returnValue: xdr.ScVal | undefined }

/** A busy network answers TRY_AGAIN_LATER; the same signed transaction can simply be sent again. */
async function send(tx: Parameters<typeof server.sendTransaction>[0]): Promise<rpc.Api.SendTransactionResponse> {
  for (let attempt = 1; ; attempt++) {
    const sent = await server.sendTransaction(tx);
    if (sent.status === 'PENDING') return sent;
    if (sent.status !== 'TRY_AGAIN_LATER' || attempt === 6) throw new Error(`transaction was not accepted: ${sent.status}`);
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}

/**
 * A token of this run's own, so the demo can sell in a dollar-like unit. It is a TEST asset with no value:
 * not USDC and not issued by anyone but the throwaway `issuer` key.
 */
export async function createTestAsset(issuer: Keypair, code: string): Promise<{ asset: Asset; contractId: string }> {
  const asset = new Asset(code, issuer.publicKey());
  await submit(issuer, Operation.createStellarAssetContract({ asset }));
  return { asset, contractId: asset.contractId(NETWORK_PASSPHRASE) };
}

/** A classic account has to opt in before it can hold an issued asset; a contract account does not. */
export async function trustAsset(holder: Keypair, asset: Asset): Promise<void> {
  const tx = buildTx(await server.getAccount(holder.publicKey()), Operation.changeTrust({ asset }));
  tx.sign(holder);
  const sent = await send(tx);
  const result = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (result.status !== 'SUCCESS') throw new Error(`changeTrust ended as ${result.status}`);
}

export function mintTestAsset(issuer: Keypair, contractId: string, to: string, stroops: bigint): Promise<Sent> {
  return submit(issuer, invokeOperation(contractId, 'mint', [new Address(to).toScVal(), i128(stroops)]));
}

/** Simulate, sign with `source`, submit and wait. Signed auth entries on the operation are kept. */
export async function submit(source: Keypair, operation: xdr.Operation): Promise<Sent> {
  const account = await server.getAccount(source.publicKey());
  const tx = buildTx(account, operation);
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  const ready = rpc.assembleTransaction(tx, sim).build();
  ready.sign(source);
  const sent = await send(ready);
  const result = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (result.status !== 'SUCCESS') throw new Error(`transaction ${sent.hash} ended as ${result.status}`);
  return { hash: sent.hash, returnValue: result.returnValue };
}

export function invokeOperation(
  contractId: string, method: string, args: xdr.ScVal[], auth?: xdr.SorobanAuthorizationEntry[],
): xdr.Operation {
  const func = xdr.HostFunction.hostFunctionTypeInvokeContract(new xdr.InvokeContractArgs({
    contractAddress: new Contract(contractId).address().toScAddress(),
    functionName: method,
    args,
  }));
  return Operation.invokeHostFunction(auth === undefined ? { func } : { func, auth });
}

export const i128 = (n: bigint): xdr.ScVal => xdr.ScVal.scvI128(new xdr.Int128Parts({ hi: 0n, lo: n }));

export function transferOperation(
  from: string, to: string, stroops: bigint, auth?: xdr.SorobanAuthorizationEntry[], asset: string = XLM_SAC,
): xdr.Operation {
  return invokeOperation(asset, 'transfer', [new Address(from).toScVal(), new Address(to).toScVal(), i128(stroops)], auth);
}

export async function deployAccount(
  deployer: Keypair, wasmHash: string, constructorArgs: xdr.ScVal[],
): Promise<{ contractId: string; hash: string }> {
  const sent = await submit(deployer, Operation.createCustomContract({
    address: new Address(deployer.publicKey()),
    wasmHash: Buffer.from(wasmHash, 'hex'),
    salt: randomBytes(32),
    constructorArgs,
  }));
  if (!sent.returnValue) throw new Error('deploy returned no contract address');
  return { contractId: Address.fromScVal(sent.returnValue).toString(), hash: sent.hash };
}
