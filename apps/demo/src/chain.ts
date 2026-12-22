// Testnet plumbing: fund throwaway accounts, simulate, submit and read back.
import { randomBytes } from 'node:crypto';
import {
  Account, Address, BASE_FEE, Contract, Keypair, Operation, TransactionBuilder, rpc, scValToNative, xdr,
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

/** Simulate, sign with `source`, submit and wait. Signed auth entries on the operation are kept. */
export async function submit(source: Keypair, operation: xdr.Operation): Promise<Sent> {
  const account = await server.getAccount(source.publicKey());
  const tx = buildTx(account, operation);
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  const ready = rpc.assembleTransaction(tx, sim).build();
  ready.sign(source);
  const sent = await server.sendTransaction(ready);
  if (sent.status !== 'PENDING') throw new Error(`transaction was not accepted: ${sent.status}`);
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

export function transferOperation(
  from: string, to: string, stroops: bigint, auth?: xdr.SorobanAuthorizationEntry[],
): xdr.Operation {
  const amount = xdr.ScVal.scvI128(new xdr.Int128Parts({ hi: 0n, lo: stroops }));
  return invokeOperation(XLM_SAC, 'transfer', [new Address(from).toScVal(), new Address(to).toScVal(), amount], auth);
}

export async function xlmBalance(holder: string): Promise<bigint> {
  const sim = await simulate(invokeOperation(XLM_SAC, 'balance', [new Address(holder).toScVal()]));
  if (!sim.result) throw new Error('balance returned nothing');
  return scValToNative(sim.result.retval) as bigint;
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
