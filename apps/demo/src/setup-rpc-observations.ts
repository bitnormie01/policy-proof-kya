import { Address, Keypair, StrKey, Transaction, hash, rpc, xdr } from '@stellar/stellar-sdk';
import { performance } from 'node:perf_hooks';
import { ACCOUNT_WASM_HASH, MAX_RULE_IDS } from '@ppkya/verifier';
import { NETWORK, TESTNET_PASSPHRASE, TESTNET_RPC_URL, XLM_SAC } from './config.js';
import { readProposal, readSetupReceipt } from './packets.js';
import { checkOfflineOperationCommitment } from './setup-rpc-operation-commitment.js';

export type IndependentFeePin = Readonly<{ runId:string; proposalSha256:string; feeSource:string }>;
type Expected = Readonly<{ kind:'birth'|'admin'; account:string; hash:string }>;
type Observed = Readonly<Expected & {
  ledger:number; order:number; closedAtMs:number; sourceSequence:bigint; feeBidStroops:bigint; feeChargedStroops:bigint;
}>;
export type SetupObservations = Readonly<{
  kind:'official/testnet-setup-observations-only'; network:typeof NETWORK;
  runId:string; proposalSha256:string; feeSource:string; records:readonly Observed[];
}>;
const cap = 2_000_000n;
const hex = (value:Uint8Array) => Buffer.from(value).toString('hex');
const ledger = (value:number) => Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff;
const second = (value:string) => /^[0-9]+$/.test(value) && Number.isSafeInteger(Number(value) * 1000);
function need(ok:unknown): asserts ok { if (!ok) throw new Error('Testnet setup observations unavailable'); }

function birth(op: Extract<Transaction['operations'][number],{type:'invokeHostFunction'}>,
  returned:xdr.ScVal, account:string, payer:string) {
  need(op.func.type === 'hostFunctionTypeCreateContractV2' && returned.type === 'scvAddress' &&
    Address.fromScVal(returned).toString() === account && (op.auth ?? []).length <= 1 &&
    (op.auth ?? []).every(e => e.credentials.type === 'sorobanCredentialsSourceAccount'));
  const create = op.func.createContractV2, pre = create.contractIdPreimage;
  need(pre.type === 'contractIdPreimageFromAddress' && Address.fromScAddress(pre.fromAddress.address).toString() === payer &&
    create.executable.type === 'contractExecutableWasm' && hex(create.executable.wasmHash.toBytes()) === ACCOUNT_WASM_HASH);
  const [owners,policies] = create.constructorArgs;
  need(create.constructorArgs.length === 2 && owners.type === 'scvVec' && owners.vec?.length === 1 &&
    policies.type === 'scvMap' && (policies.map?.length ?? 0) === 0);
  const addressPreimage = xdr.HashIdPreimage.envelopeTypeContractId(new xdr.HashIdPreimageContractId({
    networkId:hash(Buffer.from(TESTNET_PASSPHRASE)),contractIdPreimage:pre,
  }));
  need(Address.contract(hash(addressPreimage.toXdr())).toString() === account);
}
function admin(op: Extract<Transaction['operations'][number],{type:'invokeHostFunction'}>,
  returned:xdr.ScVal, account:string, at:number) {
  need(op.func.type === 'hostFunctionTypeInvokeContract' && op.auth?.length === 1 && returned.type === 'scvMap');
  const call = op.func.invokeContract, [entry] = op.auth, c = entry.credentials, root = entry.rootInvocation;
  const auth = c.type === 'sorobanCredentialsAddress' ? c.address : c.type === 'sorobanCredentialsAddressV2' ? c.addressV2 : null;
  need(call.functionName.toString() === 'add_context_rule' && call.args.length === 5 &&
    Address.fromScAddress(call.contractAddress).toString() === account &&
    auth && Address.fromScAddress(auth.address).toString() === account &&
    auth.signature.type !== 'scvVoid' && ledger(auth.signatureExpirationLedger) && auth.signatureExpirationLedger >= at &&
    root.subInvocations.length === 0 && root.function.type === 'sorobanAuthorizedFunctionTypeContractFn' &&
    root.function.contractFn.toXdr('base64') === call.toXdr('base64'));
  const ids = (returned.map ?? []).filter(row => row.key.type === 'scvSymbol' && row.key.sym.toString() === 'id');
  need(ids.length === 1 && ids[0].val.type === 'scvU32' && ids[0].val.u32 < MAX_RULE_IDS);
}

function observe(r:rpc.Api.GetTransactionResponse, e:Expected, payer:string, start:number, end:number, now:number):Observed {
  need(r.status === rpc.Api.GetTransactionStatus.SUCCESS && r.txHash === e.hash && r.feeBump === false &&
    ledger(r.oldestLedger) && ledger(r.ledger) && ledger(r.latestLedger) && ledger(r.applicationOrder) &&
    r.oldestLedger <= r.ledger && r.ledger <= r.latestLedger && Number.isSafeInteger(r.createdAt) &&
    Number.isSafeInteger(r.createdAt * 1000));
  const close = r.createdAt * 1000, envelope = r.envelopeXdr;
  need(close >= start && close < end && close <= now && envelope.type === 'envelopeTypeTx' &&
    envelope.toXdr('base64').length <= 32768);
  const tx = new Transaction(envelope, TESTNET_PASSPHRASE);
  const t = tx.timeBounds, authenticated = tx.hash();
  need(hex(authenticated) === e.hash && tx.source === payer && tx.memo.type === 'none' &&
    tx.ledgerBounds === undefined && tx.minAccountSequence === undefined &&
    (tx.minAccountSequenceAge ?? 0n) === 0n && (tx.minAccountSequenceLedgerGap ?? 0) === 0 && !tx.extraSigners?.length &&
    tx.signatures.length === 1 && Keypair.fromPublicKey(payer).verify(authenticated,tx.signatures[0].signature.toBytes()) &&
    t && second(t.minTime) && second(t.maxTime) && Number(t.minTime) * 1000 <= close &&
    close < Number(t.maxTime) * 1000 && Number(t.maxTime) * 1000 <= end && tx.operations.length === 1);
  const fee = BigInt(tx.fee), paid = r.resultXdr.feeCharged, [op] = tx.operations;
  need(fee > 0n && fee <= cap && paid > 0n && paid <= fee && op.type === 'invokeHostFunction' &&
    (op.source === undefined || op.source === payer));
  const meta = r.resultMetaXdr;
  checkOfflineOperationCommitment(r.resultXdr.toXdr('base64'),meta.toXdr('base64'));
  need(meta.type === 'v4' && meta.v4.sorobanMeta?.returnValue != null);
  const result = meta.v4.sorobanMeta.returnValue;
  if (e.kind === 'birth') birth(op,result,e.account,payer);
  else admin(op,result,e.account,r.ledger);
  return Object.freeze({...e,ledger:r.ledger,order:r.applicationOrder,closedAtMs:close,
    sourceSequence:BigInt(tx.sequence),feeBidStroops:fee,feeChargedStroops:paid});
}

// The pin must come from the owning run, not from the receipt or earlier unrelated activity.
// This only observes same-run envelopes; it cannot issue VerifiedSetup or authorize any write.
export async function readOfficialSetupObservations(
  proposalWire:string, receiptWire:string, pin:IndependentFeePin,
):Promise<SetupObservations> {
  try {
    const mono = performance.now(), start = Date.now(), p = readProposal(proposalWire,start);
    const alive = () => { const now = Date.now(); need(now >= start && now < p.expiresAtMs &&
      performance.now() - mono < p.expiresAtMs - start); return now; };
    const r = await readSetupReceipt(receiptWire,p,start);
    const { runId,proposalSha256,feeSource } = pin;
    need(runId === p.runId && proposalSha256 === r.proposalSha256 && StrKey.isValidEd25519PublicKey(feeSource) &&
      ![p.payTo,p.cappedAgent,p.aboveCeilingAgent].includes(feeSource) &&
      r.capped.account !== XLM_SAC && r.aboveCeiling.account !== XLM_SAC);
    alive();
    const expected = [r.capped,r.aboveCeiling].flatMap((a):Expected[] => [
      {kind:'birth',account:a.account,hash:a.deployTx},{kind:'admin',account:a.account,hash:a.adminTx}]);
    const rpcClient = new rpc.Server(TESTNET_RPC_URL,{allowHttp:false,timeout:5000});
    rpcClient.httpClient.defaults.maxRedirects = 0;
    rpcClient.httpClient.defaults.maxContentLength = 512 * 1024;
    need((await rpcClient.getNetwork()).passphrase === TESTNET_PASSPHRASE); alive();
    const records:Observed[] = [];
    for (const e of expected) {
      alive();
      const result = await rpcClient.getTransaction(e.hash);
      const checkedAt = alive();
      const row = observe(result,e,feeSource,p.issuedAtMs,p.expiresAtMs,checkedAt), prev = records.at(-1);
      need(!prev || row.sourceSequence === prev.sourceSequence + 1n &&
        (row.ledger > prev.ledger && row.closedAtMs > prev.closedAtMs ||
          row.ledger === prev.ledger && row.order > prev.order && row.closedAtMs === prev.closedAtMs));
      records.push(row);
    }
    return Object.freeze({kind:'official/testnet-setup-observations-only',network:NETWORK,
      runId,proposalSha256,feeSource,records:Object.freeze(records)});
  } catch { throw new Error('Testnet setup observations unavailable'); }
}
