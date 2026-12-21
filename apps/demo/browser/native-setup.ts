import { Address, BASE_FEE, Keypair, Operation, StrKey, Transaction, TransactionBuilder, rpc } from '@stellar/stellar-sdk';
import { SmartAccountKit, MemoryStorage, createCallContractContext, createEd25519Signer,
  createSpendingLimitParams, signFeePayer, type WalletStorage } from 'smart-account-kit';
import { ACCOUNT_WASM_HASH, ED25519_VERIFIER, WEBAUTHN_VERIFIER, SPENDING_LIMIT_POLICY } from '../../../packages/verifier/src/constants.js';
import { DAILY_ABOVE_CEILING_STROOPS, DAILY_CEILING_STROOPS, LIMIT_PERIOD_LEDGERS, NETWORK, PAYMENT_STROOPS,
  RULE_ABOVE_CEILING, RULE_CAPPED, TESTNET_PASSPHRASE, TESTNET_RPC_URL, XLM_SAC } from '../src/config.js';
import { proposalText, readProposal, setupReceiptText, type AccountReceipt, type PublicProposal } from '../src/packets.js';
import { PREVIEW_ORIGIN, previewContext, reviewBytes } from './review.js';
import { mountPublicSetupReceiptDownload } from './setup-receipt-download.js';
import { sdkImportSummary } from './sdk-profile.js';
import { captureSetupEnvelope, checkSetupBirth, checkSetupEnvelope, setupEnvelopeDigest, SETUP_TX_FEE_CAP_STROOPS } from './setup-envelope.js';
import { createBoundedSetupRpc, SETUP_FRIENDBOT_URL } from './setup-transport.js';
import { createSetupCeremonyGuard } from './setup-ceremony.js';
import { createFeeAddressHandoff } from './fee-address-handoff.js';

// Nonshipping source. There is deliberately NO query, build variable, storage flag, or caller-supplied unlock.
function released(): boolean { return false; }
let sessionClaimed = false;
const STOP = 'Stopped. An already approved or in-flight operation may finish. Do not repeat a broadcast. Reconcile public receipts first.';
const LOCK = 'Native setup locked. No account, request, passkey or transaction was created by this panel.';
type Role = 'capped' | 'aboveCeiling';
type Stage = 'check' | 'fund' | 'register' | 'deploy' | 'connect' | 'prepare' | 'authorize' | 'submit-rule' | 'export' | 'done';
type Captured = ReturnType<typeof captureSetupEnvelope>;
type Held = { raw: string; sequence: string; view: Captured;
  authority?: { referenceLedger: number; expirationLedger: number } };
const LOCAL_ENVELOPE_SECONDS = 30;
export const SETUP_ADMIN_AUTH_LEDGERS = 12;
const MAX_LEDGER = 0xffffffff;
const NATIVE_MIN_MS = 120000;

function insist(value: unknown): asserts value { if (!value) throw new Error('Native setup unavailable'); }
function context(): boolean {
  return previewContext(location.origin, location.pathname, isSecureContext, top === self) &&
    !location.search && !location.hash && !navigator.serviceWorker?.controller;
}
function storage(): WalletStorage {
  const values = new Map<string,string>();
  return { getItem: k => values.get(k) ?? null, setItem: (k,v) => { values.set(k,v); },
    removeItem: k => { values.delete(k); } };
}
function makeKit(fee: Keypair, remaining: number, memory: MemoryStorage,
  webAuthn:ReturnType<typeof createSetupCeremonyGuard>['webAuthn']): SmartAccountKit {
  insist(remaining > 0);
  return new SmartAccountKit({ rpcUrl:TESTNET_RPC_URL, networkPassphrase:TESTNET_PASSPHRASE, accountWasmHash:ACCOUNT_WASM_HASH,
    acceptedWasmHashes:[ACCOUNT_WASM_HASH], acceptedBirthWasmHashes:[ACCOUNT_WASM_HASH], webauthnVerifierAddress:WEBAUTHN_VERIFIER,
    ed25519VerifierAddress:ED25519_VERIFIER, allowedOrigins:[PREVIEW_ORIGIN], rpId:'localhost', rpName:'Policy-Proof KYA Testnet',
    deployerSecret:fee.secret(), defaultPolicies:[], storage:memory, externalSignerStorage:storage(), webAuthn,
    signatureExpirationLedgers:SETUP_ADMIN_AUTH_LEDGERS,
    sessionExpiryMs:remaining, timeoutInSeconds:LOCAL_ENVELOPE_SECONDS, indexerUrl:false, horizonUrl:false });
}
function roleRule(p: PublicProposal, role: Role) {
  return role === 'capped' ? { name:RULE_CAPPED, cap:DAILY_CEILING_STROOPS, agent:p.cappedAgent }
    : { name:RULE_ABOVE_CEILING, cap:DAILY_ABOVE_CEILING_STROOPS, agent:p.aboveCeilingAgent };
}
function prepare(kit: SmartAccountKit, p: PublicProposal, role: Role) {
  const { name, cap, agent } = roleRule(p,role);
  const policy = kit.convertPolicyParams('spending_limit',createSpendingLimitParams(cap,LIMIT_PERIOD_LEDGERS));
  return kit.rules.add(createCallContractContext(XLM_SAC),name,
    [createEd25519Signer(ED25519_VERIFIER,StrKey.decodeEd25519PublicKey(agent))],new Map([[SPENDING_LIMIT_POLICY,policy]]));
}
function ruleOperation(tx: unknown, account: string) {
  insist(tx instanceof Transaction && tx.operations.length === 1);
  const op = tx.operations[0];
  insist(op.type === 'invokeHostFunction' && !op.source && op.func.type === 'hostFunctionTypeInvokeContract');
  const call = op.func.invokeContract;
  insist(Address.fromScAddress(call.contractAddress).toString() === account && call.functionName.toString() === 'add_context_rule');
  return op;
}

// The pinned policy's install is a direct account-to-policy call. The host handles
// its invoker authorization; no child belongs to the externally approved tree.
export function setupAuthorizationIsRootOnly(root: import('@stellar/stellar-sdk').xdr.SorobanAuthorizedInvocation): boolean {
  return root.subInvocations.length === 0;
}

// Separate ledger bound: this does not replace the 30-second transaction envelope.
export function setupAuthorizationLedgerWindow(reference: number, expiration: number, at: number): boolean {
  return Number.isSafeInteger(reference) && reference > 0 && reference <= MAX_LEDGER - SETUP_ADMIN_AUTH_LEDGERS &&
    expiration === reference + SETUP_ADMIN_AUTH_LEDGERS && Number.isSafeInteger(at) && at >= reference && at < expiration;
}

function ownAuth(op: ReturnType<typeof ruleOperation>, account: string, signed: boolean) {
  insist(op.auth?.length === 1 && op.func.type === 'hostFunctionTypeInvokeContract');
  const entry = op.auth[0], c = entry.credentials;
  insist(c.type === 'sorobanCredentialsAddress' || c.type === 'sorobanCredentialsAddressV2');
  const address = c.type === 'sorobanCredentialsAddress' ? c.address : c.addressV2;
  const root = entry.rootInvocation.function;
  insist(setupAuthorizationIsRootOnly(entry.rootInvocation) &&
    Address.fromScAddress(address.address).toString() === account &&
    (signed ? address.signature.type !== 'scvVoid' : address.signature.type === 'scvVoid') &&
    root.type === 'sorobanAuthorizedFunctionTypeContractFn' &&
    root.contractFn.toXdr('base64') === op.func.invokeContract.toXdr('base64'));
  return { entries:op.auth, invocation:entry.rootInvocation.toXdr('base64'), nonce:address.nonce.toString(),
    expirationLedger:address.signatureExpirationLedger };
}
const createOptions = { autoSubmit:false, autoFund:false, forceMethod:'rpc',
  authenticatorSelection:{authenticatorAttachment:'platform',residentKey:'required'} } as const;

export async function mountNativeSetup(host: HTMLElement, bytes: Uint8Array, separateDigest: string): Promise<() => void> {
  const details = document.createElement('pre'), hints = document.createElement('pre'), status = document.createElement('output');
  const go = document.createElement('button'), cancel = document.createElement('button');
  go.type = cancel.type = 'button'; go.disabled = true; go.textContent = 'Native setup unavailable'; cancel.textContent = 'Cancel';
  host.replaceChildren(details,go,cancel,status,hints); status.textContent = LOCK;
  const listeners = new AbortController();
  const timer: {id?:number} = {};
  let closed = false, busy = false, stage: Stage = 'check';
  let fee: Keypair | undefined, read: ReturnType<typeof createBoundedSetupRpc> | undefined;
  let kit: SmartAccountKit | undefined, memory: MemoryStorage | undefined, credential: string | undefined;
  let prepared: Awaited<ReturnType<typeof prepare>> | undefined, envelope: Held | undefined;
  let account: string | undefined, birthHash: string | undefined, A: AccountReceipt | undefined, B: AccountReceipt | undefined;
  let role: Role = 'capped';
  const feeHandoff = createFeeAddressHandoff(confirmed => {
    if (!closed && !busy && stage === 'fund') go.disabled = !confirmed;
  },listeners.signal);
  host.insertBefore(feeHandoff.panel,go);
  function clearRole() {
    kit = undefined; memory = undefined; credential = undefined; prepared = undefined;
    envelope = undefined; account = undefined; birthHash = undefined;
  }
  function stop() {
    if (closed) return;
    closed = true; go.disabled = cancel.disabled = true;
    status.textContent = released() ? STOP : LOCK;
    listeners.abort(); if (timer.id !== undefined) window.clearTimeout(timer.id);
    read?.close(); read = undefined; fee = undefined; A = undefined; B = undefined; clearRole();
  }
  cancel.addEventListener('click',stop,{signal:listeners.signal});
  window.addEventListener('pagehide',stop,{signal:listeners.signal});
  if (!context()) { stop(); return stop; }
  let review: Awaited<ReturnType<typeof reviewBytes>>;
  try { review = await reviewBytes(bytes,separateDigest,Date.now); } catch { stop(); return stop; }
  if (closed || !context()) { stop(); return stop; }
  const p = review.proposal, canonical = proposalText(p), monoEnd = performance.now() + p.expiresAtMs - Date.now();
  timer.id = window.setTimeout(stop,Math.max(0,p.expiresAtMs - Date.now()));
  details.textContent = [
    'Testnet only. No real money. No agent payment in this setup.', 'Run: ' + p.runId, 'Verified proposal fingerprint: ' + review.fingerprint,
    'Expires: ' + new Date(p.expiresAtMs).toISOString(), 'Payee (later): ' + p.payTo, 'Price (later, stroops): ' + PAYMENT_STROOPS,
    'XLM asset: ' + XLM_SAC, 'A: ' + p.cappedAgent + ' / ' + DAILY_CEILING_STROOPS + ' stroops', 'B: ' + p.aboveCeilingAgent + ' / ' + DAILY_ABOVE_CEILING_STROOPS + ' stroops',
    'Each cap lasts per ' + LIMIT_PERIOD_LEDGERS + ' ledgers; B is capped but above the merchant ceiling.',
    'Each fresh account retains a distinct native owner. Only your temporary local Testnet fee account pays network fees.',
    'Fee cap: ' + SETUP_TX_FEE_CAP_STROOPS + ' test stroops per transaction, 0.8 test XLM for all four at most; Friendbot is separate.',
    'No agent payment or uncapped rule is authorized by these setup actions.',
    'Testnet records can permanently expose public credential metadata. Passkeys can persist or sync. No guarantee of hardware attestation.',
    'No PIN, key, biometric or credential data should be entered into this page or chat. Use only your genuine OS/browser prompt.',
    'Cancel stops subsequent steps, not a broadcast or an already approved action. Close the tab after saving the public-only result.'
  ].join('\n');
  if (!released()) return stop;
  if (sessionClaimed) { stop(); return stop; }
  sessionClaimed = true;
  status.textContent = 'Review each action separately. Neither setup nor payment is verified.';
  function alive() {
    insist(!closed && released() && context() && host.isConnected && go.parentElement === host && performance.now() < monoEnd);
    readProposal(canonical,Date.now());
  }
  const owner = createSetupCeremonyGuard(listeners.signal,intent=>{
    alive();
    insist(busy && stage === intent.kind && document.hasFocus() && document.visibilityState === 'visible');
  });
  function button(next: Stage, label: string) {
    alive(); stage = next; go.textContent = label; go.disabled = next === 'done' || next === 'fund';
  }
  function note(hash: string) {
    // A public candidate, not a verified result; do not automatically replay a failure.
    hints.textContent += '\nPublic transaction hash (reconcile against Testnet): ' + hash;
  }
  function requireNativeTime() {
    alive();
    insist(p.expiresAtMs - Date.now() >= NATIVE_MIN_MS && monoEnd - performance.now() >= NATIVE_MIN_MS);
  }
  async function scopedSubmit(held: Held, payer: string, kind: 'deploy'|'rule', target: string) {
    insist(read);
    const server = read.server;
    const latestAccount = await server.getAccount(payer);
    alive();
    const next = (BigInt(latestAccount.sequenceNumber()) + 1n).toString();
    const checked = captureSetupEnvelope(held.raw,payer,next,Date.now(),p.expiresAtMs);
    insist(next === held.sequence && checked.publicHash === held.view.publicHash);
    const digest = await setupEnvelopeDigest(held.raw);
    alive();
    if (kind === 'rule') {
      insist(held.authority);
      const { referenceLedger, expirationLedger } = held.authority;
      const tip = await server.getLatestLedger();
      alive();
      insist(setupAuthorizationLedgerWindow(referenceLedger,expirationLedger,tip.sequence));
    }
    const write = createBoundedSetupRpc(checked.expiryMs,listeners.signal,{kind:'envelope',sha256:digest});
    try {
      note(checked.publicHash);
      const sent = await write.server.sendTransaction(checked.tx);
      alive(); insist(sent.status === 'PENDING' && sent.hash === checked.publicHash);
    } finally { write.close(); }
    const observed = await server.pollTransaction(checked.publicHash,{attempts:8});
    alive();
    insist(observed.status === rpc.Api.GetTransactionStatus.SUCCESS && !observed.feeBump &&
      observed.txHash === checked.publicHash && Number.isSafeInteger(observed.ledger) && observed.ledger > 0 &&
      observed.envelopeXdr.toXdr('base64') === held.raw);
    if (kind === 'deploy') insist(observed.returnValue?.type === 'scvAddress' && Address.fromScVal(observed.returnValue).toString() === target);
    return {hash:checked.publicHash,ledger:observed.ledger};
  }
  async function step() {
    alive();
    if (stage === 'check') {
      insist(sdkImportSummary().startsWith('Offline SDK profile') && typeof PublicKeyCredential !== 'undefined' &&
        await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
      alive();
      const owned = createBoundedSetupRpc(p.expiresAtMs,listeners.signal,{kind:'none'});
      read = owned;
      insist((await owned.server.getHealth()).status === 'healthy'); alive();
      insist((await owned.server.getNetwork()).passphrase === TESTNET_PASSPHRASE);
      alive(); fee = Keypair.random();
      insist(![p.payTo,p.cappedAgent,p.aboveCeilingAgent].includes(fee.publicKey()));
      feeHandoff.show(fee.publicKey());
      status.textContent = 'Copy and share the public fee address before requesting any Testnet funds.';
      button('fund','Request Testnet Friendbot funds for the fee address above'); return;
    }
    insist(read && fee);
    const s = read.server, payer = fee, payerAddress = payer.publicKey();
    if (stage === 'fund') {
      insist(feeHandoff.approvedFor(payerAddress));
      feeHandoff.seal();
      const write = createBoundedSetupRpc(p.expiresAtMs,listeners.signal,{kind:'friendbot',feeAddress:payerAddress});
      try {
        const funded = await write.server.requestAirdrop(payerAddress,SETUP_FRIENDBOT_URL);
        alive(); insist(funded.accountId() === payerAddress);
      } finally { write.close(); }
      const entry = await s.getAccountEntry(payerAddress);
      insist(entry.balance > 0n); alive();
      button('register','Register Testnet platform passkey A only; no deployment yet'); return;
    }
    if (stage === 'register') {
      requireNativeTime();
      const pendingStore = new MemoryStorage(), k = makeKit(payer,p.expiresAtMs-Date.now(),pendingStore,owner.webAuthn);
      const result = await owner.run({kind:'register'},()=>
        k.createWallet('Policy-Proof KYA Testnet','KYA-' + p.runId.slice(0,12) + '-' + role,createOptions));
      alive();
      insist(result.submitResult === undefined && result.fundResult === undefined && result.signedTransaction &&
        StrKey.isValidContract(result.contractId) && A?.account !== result.contractId && !k.isConnected);
      const pending = await pendingStore.get(result.credentialId);
      alive();
      insist(pending?.deploymentStatus === 'pending' && pending.isPrimary === true && pending.contractId === result.contractId &&
        pending.birthWasmHash === ACCOUNT_WASM_HASH && pending.birthConstructorArgsHash && !pending.creationTransactionHash);
      const latest = await s.getAccount(payerAddress);
      alive();
      const next = (BigInt(latest.sequenceNumber()) + 1n).toString();
      const view = captureSetupEnvelope(result.signedTransaction,payerAddress,next,Date.now(),p.expiresAtMs);
      checkSetupBirth(view.op,payerAddress,result.contractId,ACCOUNT_WASM_HASH,pending.birthConstructorArgsHash);
      kit = k; memory = pendingStore; credential = result.credentialId; account = result.contractId;
      envelope = { raw:result.signedTransaction,sequence:next,view };
      button('deploy','Deploy ' + role + ' account ' + account + ': fee ' + view.tx.fee + ' stroops, sequence ' + next +
        ', expires ' + new Date(view.expiryMs).toISOString()); return;
    }
    if (stage === 'export') {
      insist(A && B);
      const text = setupReceiptText({version:1,network:NETWORK,runId:p.runId,
        proposalSha256:review.fingerprint,capped:A,aboveCeiling:B});
      const exportArea = document.createElement('div');
      host.append(exportArea);
      alive(); button('done','Prepared public handoff; no cloud proof or payment yet');
      read.close(); read = undefined; fee = undefined; A = undefined; B = undefined;
      await mountPublicSetupReceiptDownload(exportArea,review,text,listeners.signal);
      alive(); status.textContent = 'Only the public setup receipt is available for download.'; return;
    }
    insist(kit && memory && credential && account);
    if (stage === 'deploy') {
      insist(envelope);
      const confirmed = await scopedSubmit(envelope,payerAddress,'deploy',account);
      alive();
      await memory.update(credential,{creationTransactionHash:confirmed.hash,creationLedger:confirmed.ledger});
      alive(); birthHash = confirmed.hash; envelope = undefined;
      button('connect','Freshly verify your native owner for ' + account + ' (no transaction)'); return;
    }
    insist(birthHash);
    if (stage === 'connect') {
      requireNativeTime();
      const connectedKit = kit, credentialId = credential, contractId = account;
      const connected = await owner.run({kind:'connect',credential:credentialId},()=>
        connectedKit.connectWallet({credentialId,contractId,fresh:true}));
      alive(); insist(connected?.contractId === account && connected.credentialId === credential && kit.contractId === account);
      button('prepare','Prepare the displayed scoped rule for ' + account + ' (simulation only)'); return;
    }
    if (stage === 'prepare') {
      const tx = await prepare(kit,p,role);
      alive(); ownAuth(ruleOperation(tx.built,account),account,false);
      prepared = tx;
      const rule = roleRule(p,role);
      button('authorize','Authorize ' + rule.name + ' on ' + account + ' for ' + rule.agent +
        ', only ' + XLM_SAC + ', limit ' + rule.cap + ' stroops per ' + LIMIT_PERIOD_LEDGERS + ' ledgers; no submission yet'); return;
    }
    if (stage === 'authorize') {
      insist(prepared); requireNativeTime();
      const initial = ruleOperation(prepared.built,account);
      const expected = ownAuth(initial,account,false), original = initial.func.toXdr('base64');
      const referenceLedger = (await s.getLatestLedger()).sequence;
      requireNativeTime();
      const expiration = referenceLedger + SETUP_ADMIN_AUTH_LEDGERS;
      insist(setupAuthorizationLedgerWindow(referenceLedger,expiration,referenceLedger));
      const existingKit = kit, draftRule = prepared;
      const approved = await owner.run({kind:'authorize',credential},()=>existingKit.signAdmin(draftRule,{expiration}));
      alive();
      const signedOp = ruleOperation(approved.built,account), authorized = ownAuth(signedOp,account,true);
      insist(signedOp.func.toXdr('base64') === original && authorized.invocation === expected.invocation &&
        authorized.nonce === expected.nonce && authorized.expirationLedger === expiration);
      prepared = undefined;
      const source = await s.getAccount(payerAddress);
      alive();
      const next = (BigInt(source.sequenceNumber()) + 1n).toString();
      const draft = new TransactionBuilder(source,{fee:BASE_FEE,networkPassphrase:TESTNET_PASSPHRASE})
        .addOperation(Operation.invokeHostFunction({func:signedOp.func,auth:authorized.entries}))
        .setTimeout(LOCAL_ENVELOPE_SECONDS).build();
      const simulation = await s.simulateTransaction(draft,undefined,'enforce',true);
      alive();
      insist(rpc.Api.isSimulationSuccess(simulation) && !rpc.Api.isSimulationRestore(simulation) &&
        setupAuthorizationLedgerWindow(referenceLedger,expiration,simulation.latestLedger));
      const tx = rpc.assembleTransaction(draft,simulation).build();
      const exact = checkSetupEnvelope(tx,payerAddress,next,Date.now(),p.expiresAtMs);
      insist(exact.func.toXdr('base64') === original && exact.auth?.length === authorized.entries.length &&
        exact.auth.every((entry,i)=>entry.toXdr('base64') === authorized.entries[i].toXdr('base64')));
      signFeePayer(tx,payer,{shouldUseFeeSponsoring:()=>false,hasSourceAccountAuth:()=>false},{forceMethod:'rpc'});
      const raw = tx.toXdr(), view = captureSetupEnvelope(raw,payerAddress,next,Date.now(),p.expiresAtMs);
      envelope = {raw,sequence:next,view,authority:{referenceLedger,expirationLedger:expiration}};
      button('submit-rule','Submit authorized ' + roleRule(p,role).name + ' on ' + account +
        ': fee ' + view.tx.fee + ' stroops, sequence ' + next + ', expires ' + new Date(view.expiryMs).toISOString() +
        '; authorization stops at ledger ' + expiration); return;
    }
    if (stage === 'submit-rule') {
      insist(envelope);
      const sent = await scopedSubmit(envelope,payerAddress,'rule',account);
      alive();
      const row = {account,deployTx:birthHash,adminTx:sent.hash};
      await kit.disconnect();
      alive(); clearRole();
      if (role === 'capped') {
        A = row; role = 'aboveCeiling';
        button('register','Register a separate Testnet platform passkey B only; no deployment yet');
      } else {
        B = row; button('export','Prepare only the public setup receipt (requires independent cloud verification)');
      }
      return;
    }
    throw new Error(LOCK);
  }
  button('check','Check your platform and Testnet network; prepare a new RAM-only local fee account');
  go.addEventListener('click',async event => {
    if (closed || busy || go.disabled || event.currentTarget !== go || !event.isTrusted ||
        !navigator.userActivation?.isActive || !document.hasFocus() || document.visibilityState !== 'visible') return;
    busy = true; go.disabled = true;
    try { await step(); } catch { stop(); } finally { busy = false; }
  },{signal:listeners.signal});
  return stop;
}
