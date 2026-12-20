import { Address, Keypair, StrKey, Transaction, TransactionBuilder, rpc, xdr } from '@stellar/stellar-sdk';
import { SmartAccountKit, MemoryStorage, createCallContractContext, createEd25519Signer,
  createSpendingLimitParams, type TransactionResult, type WalletStorage } from 'smart-account-kit';
import { ACCOUNT_WASM_HASH, ED25519_VERIFIER, WEBAUTHN_VERIFIER, SPENDING_LIMIT_POLICY } from '../../../packages/verifier/src/constants.js';
import { DAILY_ABOVE_CEILING_STROOPS, DAILY_CEILING_STROOPS, LIMIT_PERIOD_LEDGERS, NETWORK, PAYMENT_STROOPS,
  RULE_ABOVE_CEILING, RULE_CAPPED, TESTNET_PASSPHRASE, TESTNET_RPC_URL, XLM_SAC } from '../src/config.js';
import { proposalText, readProposal, setupReceiptText, type AccountReceipt, type PublicProposal } from '../src/packets.js';
import { PREVIEW_ORIGIN, previewContext, reviewBytes } from './review.js';
import { mountPublicSetupReceiptDownload } from './setup-receipt-download.js';
import { sdkImportSummary } from './sdk-profile.js';

// Nonshipping source. There is deliberately NO query, build variable, storage flag, or caller-supplied unlock.
function released(): boolean { return false; }
let sessionClaimed = false;
const FRIEND = 'https://friendbot.stellar.org';
const STOP = 'Stopped. An already approved or in-flight operation may finish. Do not repeat a broadcast. Reconcile public receipts first.';
const LOCK = 'Native setup locked. No account, request, passkey or transaction was created by this panel.';
type Role = 'capped' | 'aboveCeiling';
type Stage = 'check' | 'fund' | 'createA' | 'prepareA' | 'approveA' | 'createB' | 'prepareB' | 'approveB' | 'export' | 'done';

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
function makeKit(fee: Keypair, remaining: number): SmartAccountKit {
  insist(remaining > 0);
  return new SmartAccountKit({ rpcUrl:TESTNET_RPC_URL, networkPassphrase:TESTNET_PASSPHRASE, accountWasmHash:ACCOUNT_WASM_HASH,
    acceptedWasmHashes:[ACCOUNT_WASM_HASH], acceptedBirthWasmHashes:[ACCOUNT_WASM_HASH], webauthnVerifierAddress:WEBAUTHN_VERIFIER,
    ed25519VerifierAddress:ED25519_VERIFIER, allowedOrigins:[PREVIEW_ORIGIN], rpId:'localhost', rpName:'Policy-Proof KYA Testnet',
    deployerSecret:fee.secret(), defaultPolicies:[], storage:new MemoryStorage(), externalSignerStorage:storage(),
    sessionExpiryMs:remaining, timeoutInSeconds:30, indexerUrl:false, horizonUrl:false });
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
// Local re-read, never cloud/birth/rule proof. No raw SDK/auth object leaves this function.
async function observed(server: rpc.Server, result: TransactionResult | undefined, source: string,
  account: string, kind: 'birth'|'rule', note: (hash:string)=>void, alive: () => void): Promise<string> {
  if (result?.hash && /^[0-9a-f]{64}$/.test(result.hash) && result.hash.length === 64) note(result.hash);
  insist(result?.success && result.hash.length === 64 && /^[0-9a-f]{64}$/.test(result.hash));
  const hash = result.hash; alive();
  insist((await server.getNetwork()).passphrase === TESTNET_PASSPHRASE);
  alive(); const r = await server.getTransaction(hash);
  insist(r.status === rpc.Api.GetTransactionStatus.SUCCESS && r.txHash === hash && !r.feeBump &&
    Number.isSafeInteger(r.ledger) && r.ledger > 0 && (result.ledger === undefined || result.ledger === r.ledger));
  const tx = TransactionBuilder.fromXdr(r.envelopeXdr,TESTNET_PASSPHRASE);
  insist(tx instanceof Transaction && tx.source === source && tx.operations.length === 1 && xdr.encodeBytes(tx.hash(),'hex') === hash);
  const op = tx.operations[0];
  insist(op.type === 'invokeHostFunction' && (!op.source || op.source === source));
  if (kind === 'birth') {
    insist(op.func.type === 'hostFunctionTypeCreateContractV2' && r.returnValue?.type === 'scvAddress' &&
      Address.fromScVal(r.returnValue).toString() === account);
  } else {
    insist(op.func.type === 'hostFunctionTypeInvokeContract');
    const c = op.func.invokeContract;
    insist(c.functionName.toString() === 'add_context_rule' && Address.fromScAddress(c.contractAddress).toString() === account);
  }
  return hash;
}
const createOptions = { autoSubmit:true, autoFund:false, forceMethod:'rpc',
  authenticatorSelection:{authenticatorAttachment:'platform',residentKey:'required'} } as const;

export async function mountNativeSetup(host: HTMLElement, bytes: Uint8Array, separateDigest: string): Promise<() => void> {
  const details = document.createElement('pre'), hints = document.createElement('pre'), status = document.createElement('output');
  const go = document.createElement('button'), cancel = document.createElement('button');
  go.type = cancel.type = 'button'; go.disabled = true; go.textContent = 'Native setup unavailable'; cancel.textContent = 'Cancel';
  host.replaceChildren(details,go,cancel,status,hints); status.textContent = LOCK;
  const listeners = new AbortController();
  const timer: {id?:number} = {};
  let closed = false, busy = false, stage: Stage = 'check';
  let fee: Keypair | undefined, server: rpc.Server | undefined, kit: SmartAccountKit | undefined;
  let prepared: Awaited<ReturnType<typeof prepare>> | undefined;
  let birth: {account:string;deployTx:string} | undefined, A: AccountReceipt | undefined, B: AccountReceipt | undefined;
  function stop() {
    if (closed) return;
    closed = true; go.disabled = cancel.disabled = true;
    status.textContent = released() ? STOP : LOCK;
    listeners.abort(); if (timer.id !== undefined) window.clearTimeout(timer.id);
    fee = undefined; server = undefined; kit = undefined; prepared = undefined; birth = undefined; A = undefined; B = undefined;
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
  function button(next: Stage, label: string) {
    alive(); stage = next; go.textContent = label; go.disabled = next === 'done';
  }
  function note(hash: string) {
    // A public candidate, not a verified result; do not automatically replay a failure.
    hints.textContent += '\nPublic transaction hash (reconcile against Testnet): ' + hash;
  }
  async function step() {
    alive();
    if (stage === 'check') {
      insist(sdkImportSummary().startsWith('Offline SDK profile') && typeof PublicKeyCredential !== 'undefined' &&
        await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
      alive();
      const s = new rpc.Server(TESTNET_RPC_URL,{allowHttp:false,timeout:10000});
      insist((await s.getHealth()).status === 'healthy'); alive();
      insist((await s.getNetwork()).passphrase === TESTNET_PASSPHRASE);
      alive(); server = s; fee = Keypair.random();
      insist(![p.payTo,p.cappedAgent,p.aboveCeilingAgent].includes(fee.publicKey()));
      button('fund','Request Testnet Friendbot funds only for this new fee account: ' + fee.publicKey()); return;
    }
    insist(server && fee);
    const s = server, payer = fee;
    if (stage === 'fund') {
      insist((await s.getNetwork()).passphrase === TESTNET_PASSPHRASE); alive();
      // Single write attempt; a lost response fails closed, never requests it again.
      const funded = await s.requestAirdrop(payer.publicKey(),FRIEND);
      insist(funded.accountId() === payer.publicKey()); alive();
      const entry = await s.getAccountEntry(payer.publicKey());
      insist(entry.balance > 0n); alive();
      button('createA','Register a new project-only platform passkey A and deploy account A on Testnet'); return;
    }
    if (stage === 'createA' || stage === 'createB') {
      const role = stage === 'createA' ? 'capped' : 'aboveCeiling';
      const k = makeKit(payer,p.expiresAtMs-Date.now());
      const result = await k.createWallet('Policy-Proof KYA Testnet','KYA-' + p.runId.slice(0,12) + '-' + role,createOptions);
      insist(StrKey.isValidContract(result.contractId));
      const hash = await observed(s,result.submitResult,payer.publicKey(),result.contractId,'birth',note,alive);
      alive(); insist(A?.account !== result.contractId);
      kit = k; birth = {account:result.contractId,deployTx:hash};
      button(role === 'capped' ? 'prepareA':'prepareB','Prepare the displayed scoped rule for ' + birth.account + ' (read/simulation only)'); return;
    }
    if (stage === 'prepareA' || stage === 'prepareB') {
      insist(kit && birth); const role = stage === 'prepareA' ? 'capped':'aboveCeiling';
      const tx = await prepare(kit,p,role);
      alive(); prepared = tx;
      const rule = roleRule(p,role);
      button(role === 'capped' ? 'approveA':'approveB','Approve ' + rule.name + ' on ' + birth.account + ' for ' + rule.agent +
        ', only ' + XLM_SAC + ', limit ' + rule.cap + ' stroops per ' + LIMIT_PERIOD_LEDGERS + ' ledgers'); return;
    }
    if (stage === 'approveA' || stage === 'approveB') {
      insist(kit && birth && prepared); const pending = birth, role = stage === 'approveA' ? 'capped':'aboveCeiling';
      const result = await kit.signAndSubmitAdmin(prepared,{forceMethod:'rpc'});
      const hash = await observed(s,result,payer.publicKey(),pending.account,'rule',note,alive);
      alive(); const row = {account:pending.account,deployTx:pending.deployTx,adminTx:hash};
      kit = undefined; prepared = undefined; birth = undefined;
      if (role === 'capped') { A = row; button('createB','Register a separate project-only platform passkey B and deploy account B on Testnet'); }
      else { B = row; button('export','Show only the public handoff receipt (requires independent cloud verification)'); }
      return;
    }
    insist(stage === 'export' && A && B);
    const text = setupReceiptText({version:1,network:NETWORK,runId:p.runId,
      proposalSha256:review.fingerprint,capped:A,aboveCeiling:B});
    const exportArea = document.createElement('div');
    host.append(exportArea);
    alive(); button('done','Prepared public handoff; no cloud proof or payment yet');
    fee = undefined; server = undefined; A = undefined; B = undefined;
    await mountPublicSetupReceiptDownload(exportArea,review,text,listeners.signal);
    alive(); status.textContent = 'Only the public setup receipt is available for download.';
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
