import { Address, StrKey, Transaction, rpc, scValToNative, type xdr } from '@stellar/stellar-sdk';
import { TESTNET_PASSPHRASE, TESTNET_RPC_URL, XLM_SAC } from './config.js';
import { checkOfflineOperationCommitment } from './setup-rpc-operation-commitment.js';

// Deployed code IDs from the verified deployment pins. Drift is a hard stop.
const POLICY = 'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5';
const VERIFIER = 'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4';
const fail = (): never => { throw new Error('No matching confirmed Testnet settlement'); };

export type TransferFacts = Readonly<{ asset: string; from: string; to: string; amount: bigint }>;
export type SettlementFacts = Readonly<{
  passphrase: string; hash: string; ledger: number; latestLedger: number; closeTimeSec: number;
  feeSource: string; feeBid: bigint; feeCharged: bigint; agent: string; ruleId: number;
  invocation: TransferFacts; event: TransferFacts;
}>;

function transfer(asset: string, from: xdr.ScVal, to: xdr.ScVal, amount: xdr.ScVal): TransferFacts {
  if (from.type !== 'scvAddress' || to.type !== 'scvAddress' || amount.type !== 'scvI128') return fail();
  const n: unknown = scValToNative(amount);
  if (typeof n !== 'bigint') return fail();
  return Object.freeze({ asset, from: Address.fromScVal(from).toString(), to: Address.fromScVal(to).toString(), amount: n });
}

function signerFacts(sig: xdr.ScVal): { agent: string; ruleId: number } {
  if (sig.type !== 'scvMap' || sig.map?.length !== 2) return fail();
  const find = (name: string): xdr.ScVal | undefined =>
    sig.map?.find(({ key }) => key.type === 'scvSymbol' && key.sym.toString() === name)?.val;
  const rs = find('context_rule_ids');
  const ss = find('signers');
  if (rs?.type !== 'scvVec' || rs.vec?.length !== 1 || rs.vec[0].type !== 'scvU32' ||
      ss?.type !== 'scvMap' || ss.map?.length !== 1) return fail();
  const signer = ss.map[0].key;
  if (signer.type !== 'scvVec' || signer.vec?.length !== 3) return fail();
  const [kind, verifier, publicBytes] = signer.vec;
  if (kind.type !== 'scvSymbol' || kind.sym.toString() !== 'External' || verifier.type !== 'scvAddress' ||
      Address.fromScVal(verifier).toString() !== VERIFIER || publicBytes.type !== 'scvBytes' ||
      publicBytes.bytes.value.length !== 32) return fail();
  return { agent: StrKey.encodeEd25519PublicKey(publicBytes.bytes.value), ruleId: rs.vec[0].u32 };
}

// Decodes committed operation events, not diagnostic events or a simulation.
export function committedTransfer(groups: xdr.ContractEvent[][]): TransferFacts {
  if (groups.length !== 1 || groups[0].length === 0 || groups[0].length > 4) return fail();
  let event: TransferFacts | undefined;
  let policySeen = false;
  // Committed operation events only; no diagnostics, simulations or transaction-level fee events.
  for (const e of groups[0]) {
    if (e.type.name !== 'contract' || !e.contractId) return fail();
    const id = StrKey.encodeContract(e.contractId.value);
    const { topics, data } = e.body.v0;
    if (topics[0]?.type !== 'scvSymbol') return fail();
    const name = topics[0].sym.toString();
    if (id === POLICY && name === 'spending_limit_enforced' && !policySeen) { policySeen = true; continue; }
    if (event || id !== XLM_SAC || name !== 'transfer' || (topics.length !== 3 && topics.length !== 4)) return fail();
    // SEP-41 native SAC can carry the asset string as the fourth topic.
    if (topics.length === 4 && (topics[3].type !== 'scvString' || scValToNative(topics[3]) !== 'native')) return fail();
    event = transfer(id, topics[1], topics[2], data);
  }
  return event ?? fail();
}

// Use the operation's committed metadata, not the SDK's separately returned event lists.
export function committedSettlementTransfer(result: xdr.TransactionResult, meta: xdr.TransactionMeta): TransferFacts {
  try {
    const commitment = checkOfflineOperationCommitment(result.toXdr('base64'), meta.toXdr('base64'));
    if (meta.type !== 'v4' || commitment.returnType !== 'scvVoid' ||
        meta.v4.operations.length !== 1 || commitment.operationEventCount !== meta.v4.operations[0].events.length) return fail();
    return committedTransfer([meta.v4.operations[0].events]);
  } catch { return fail(); }
}

// The public method's response.txHash is populated from the query in SDK 17.4.0.
// Recompute the envelope hash independently; never treat echoed txHash as evidence.
export function decodeSettlement(passphrase: string, requested: string, r: rpc.Api.GetTransactionResponse): SettlementFacts {
  try {
    if (passphrase !== TESTNET_PASSPHRASE || requested.length !== 64 || !/^[0-9a-f]{64}$/.test(requested) ||
        r.status !== rpc.Api.GetTransactionStatus.SUCCESS || r.txHash !== requested || r.feeBump ||
        r.envelopeXdr.type !== 'envelopeTypeTx' || r.resultXdr.result.type !== 'txSuccess' ||
        r.resultXdr.result.results.length !== 1 || r.oldestLedger > r.ledger || r.latestLedger < r.ledger) return fail();
    const tx = new Transaction(r.envelopeXdr, passphrase);
    if (Buffer.from(tx.hash()).toString('hex') !== requested || tx.operations.length !== 1) return fail();
    const op = tx.operations[0];
    if (op.type !== 'invokeHostFunction' || op.source !== undefined ||
        op.func.type !== 'hostFunctionTypeInvokeContract' || op.auth?.length !== 1) return fail();
    const call = op.func.invokeContract;
    if (call.functionName.toString() !== 'transfer' || call.args.length !== 3) return fail();
    const invocation = transfer(Address.fromScAddress(call.contractAddress).toString(), call.args[0], call.args[1], call.args[2]);
    const entry = op.auth[0];
    const c = entry.credentials;
    const cred = c.type === 'sorobanCredentialsAddress' ? c.address :
      c.type === 'sorobanCredentialsAddressV2' ? c.addressV2 : null;
    const root = entry.rootInvocation;
    if (!cred || Address.fromScAddress(cred.address).toString() !== invocation.from ||
        cred.signatureExpirationLedger < r.ledger || root.subInvocations.length !== 0 ||
        root.function.type !== 'sorobanAuthorizedFunctionTypeContractFn' ||
        root.function.contractFn.toXdr('hex') !== call.toXdr('hex')) return fail();
    const signer = signerFacts(cred.signature);
    const event = committedSettlementTransfer(r.resultXdr, r.resultMetaXdr);
    return Object.freeze({ passphrase, hash: requested, ledger: r.ledger, latestLedger: r.latestLedger,
      closeTimeSec: r.createdAt, feeSource: tx.source, feeBid: BigInt(tx.fee), feeCharged: r.resultXdr.feeCharged,
      agent: signer.agent, ruleId: signer.ruleId, invocation, event });
  } catch { return fail(); }
}

export async function readOfficialSettlement(hash: string): Promise<SettlementFacts> {
  if (hash.length !== 64 || !/^[0-9a-f]{64}$/.test(hash)) return fail();
  try {
    const server = new rpc.Server(TESTNET_RPC_URL, { timeout: 5000 });
    const { passphrase } = await server.getNetwork();
    if (passphrase !== TESTNET_PASSPHRASE) return fail();
    return decodeSettlement(passphrase, hash, await server.getTransaction(hash));
  } catch { return fail(); }
}
