import { StrKey } from '@stellar/stellar-sdk';
import { ACCOUNT_WASM_HASH, ED25519_VERIFIER, MAX_RULE_IDS, SPENDING_LIMIT_POLICY, WEBAUTHN_VERIFIER } from '@ppkya/verifier';
import { DAILY_ABOVE_CEILING_STROOPS, DAILY_CEILING_STROOPS, LIMIT_PERIOD_LEDGERS, RULE_ABOVE_CEILING, RULE_CAPPED, TESTNET_PASSPHRASE, TESTNET_RPC_URL, XLM_SAC } from './config.js';
import { readProposal, readSetupReceipt, type AccountReceipt } from './packets.js';

// In-process domain facts, not a file format. Symbol equality stands for exact membership
// in a single reader-local map of compared owner descriptors; no stable identifiers leave it.
type Signer = { kind: 'owner'; verifier: string; reference: symbol } | { kind: 'agent'; verifier: string; address: string };
type Rule = { id: number; name: string; context: 'Default' | 'CallContract'; target: string | null;
  validUntil: number | null; signers: Signer[]; policies: { address: string; limit: bigint; period: number }[] };
type Effect =
  | { kind: 'birth'; account: string; wasm: string; initialRules: Rule[] }
  | { kind: 'install'; account: string; authorizedAccount: string; ownerRule: number; authorizers: Signer[];
      installed: Rule; returnedRuleId: number };
type Tx = { status: 'SUCCESS'; hash: string; source: string; ledger: number; order: number;
  closedAtMs: number; effects: Effect[] } | { status: 'FAILED' | 'NOT_FOUND' | 'unresolved' };
type AccountFacts = { deployment: Tx; admin: Tx; state: { account: string; wasm: string; ledger: number;
  complete: boolean; activeRuleCount: number; rules: Rule[] } };
export type SetupChainFacts = { origin: string; passphrase: string; tip: { ledger: number; closedAtMs: number };
  capped: AccountFacts; aboveCeiling: AccountFacts };
type AccountCheck = { account: string; ruleId: number; deployLedger: number; adminLedger: number };
export type SetupComparison = { kind: 'compared-domain-facts'; ledger: number; capped: AccountCheck; aboveCeiling: AccountCheck };

const reject = (): never => { throw new Error('Setup facts unavailable or inconsistent'); };
function need(condition: unknown): asserts condition { if (!condition) reject(); }
function uint(n: number) { return Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff; }
function ruleId(n: number) { return uint(n) && n < MAX_RULE_IDS; }
function millis(n: number) { return Number.isSafeInteger(n) && n >= 0; }
function owner(rule: Rule): symbol {
  need(ruleId(rule.id) && rule.context === 'Default' && rule.target === null && rule.validUntil === null &&
    rule.policies.length === 0 && rule.signers.length === 1);
  const s = rule.signers[0];
  need(s.kind === 'owner' && s.verifier === WEBAUTHN_VERIFIER && typeof s.reference === 'symbol');
  return s.reference;
}
function scoped(rule: Rule, agent: string, cap: bigint, name: string): void {
  need(ruleId(rule.id) && rule.context === 'CallContract' && rule.target === XLM_SAC &&
    rule.name === name && rule.validUntil === null && rule.signers.length === 1 && rule.policies.length === 1);
  const s = rule.signers[0], p = rule.policies[0];
  need(s.kind === 'agent' && s.verifier === ED25519_VERIFIER && s.address === agent &&
    p.address === SPENDING_LIMIT_POLICY && p.limit === cap && p.period === LIMIT_PERIOD_LEDGERS);
}
function checked(tx: Tx, hash: string, issued: number, tip: SetupChainFacts['tip']) {
  need(tx.status === 'SUCCESS' && tx.hash === hash && StrKey.isValidEd25519PublicKey(tx.source) &&
    uint(tx.ledger) && tx.ledger > 0 && tx.ledger <= tip.ledger && uint(tx.order) && tx.order > 0 &&
    millis(tx.closedAtMs) && issued <= tx.closedAtMs && tx.closedAtMs <= tip.closedAtMs &&
    (tx.ledger !== tip.ledger || tx.closedAtMs === tip.closedAtMs) && tx.effects.length === 1);
  return tx;
}
function account(row: AccountFacts, expected: AccountReceipt, agent: string, cap: bigint,
  name: string, issued: number, tip: SetupChainFacts['tip']) {
  const d = checked(row.deployment, expected.deployTx, issued, tip);
  const a = checked(row.admin, expected.adminTx, issued, tip);
  need(d.source === a.source && (d.ledger < a.ledger || (d.ledger === a.ledger && d.order < a.order)));
  const birth = d.effects[0], add = a.effects[0], state = row.state;
  need(birth.kind === 'birth' && birth.account === expected.account && birth.wasm === ACCOUNT_WASM_HASH &&
    birth.initialRules.length === 1 && add.kind === 'install' && add.account === expected.account &&
    add.authorizedAccount === expected.account && add.authorizers.length === 1);
  const initial = birth.initialRules[0], ref = owner(initial), auth = add.authorizers[0];
  need(auth.kind === 'owner' && auth.reference === ref && auth.verifier === WEBAUTHN_VERIFIER &&
    add.ownerRule === initial.id && add.returnedRuleId === add.installed.id && initial.id !== add.installed.id);
  scoped(add.installed, agent, cap, name);
  need(state.account === expected.account && state.ledger === tip.ledger && state.complete === true &&
    state.wasm === ACCOUNT_WASM_HASH && state.activeRuleCount === 2 && state.rules.length === 2);
  const currentOwner = state.rules.find(r => r.id === initial.id);
  const currentAgent = state.rules.find(r => r.id === add.returnedRuleId);
  need(currentOwner && currentAgent && owner(currentOwner) === ref);
  scoped(currentAgent, agent, cap, name);
  return { ref, source: d.source, txs: [d, a], summary: { account: expected.account, ruleId: currentAgent.id,
    deployLedger: d.ledger, adminLedger: a.ledger } };
}

// expectedProposalText is from the same cloud run, not a second document supplied by the browser.
// Independent production decoding is a separate gate; this comparison never authorizes a live action.
export async function compareSetupFacts(expectedProposalText: string, receiptText: string,
  facts: SetupChainFacts | null, now: () => number): Promise<SetupComparison> {
  try {
    const started = now(), proposal = readProposal(expectedProposalText, started);
    const receipt = await readSetupReceipt(receiptText, proposal, started);
    const end = now();
    need(millis(end) && end >= started && end < proposal.expiresAtMs && facts &&
      facts.origin === TESTNET_RPC_URL && facts.passphrase === TESTNET_PASSPHRASE);
    const tip = facts.tip;
    need(uint(tip.ledger) && tip.ledger > 0 && millis(tip.closedAtMs) && tip.closedAtMs >= proposal.issuedAtMs &&
      tip.closedAtMs <= end && end - tip.closedAtMs <= 60_000);
    const A = account(facts.capped, receipt.capped, proposal.cappedAgent, DAILY_CEILING_STROOPS,
      RULE_CAPPED, proposal.issuedAtMs, tip);
    const B = account(facts.aboveCeiling, receipt.aboveCeiling, proposal.aboveCeilingAgent, DAILY_ABOVE_CEILING_STROOPS,
      RULE_ABOVE_CEILING, proposal.issuedAtMs, tip);
    need(A.ref !== B.ref && A.source === B.source &&
      ![proposal.payTo, proposal.cappedAgent, proposal.aboveCeilingAgent].includes(A.source));
    const txs = [...A.txs, ...B.txs].sort((x, y) => x.ledger - y.ledger || x.order - y.order);
    for (let i = 1; i < txs.length; i++) {
      const previous = txs[i - 1], current = txs[i];
      need(previous.ledger === current.ledger
        ? previous.order < current.order && previous.closedAtMs === current.closedAtMs
        : previous.closedAtMs < current.closedAtMs);
    }
    return { kind: 'compared-domain-facts', ledger: tip.ledger, capped: A.summary, aboveCeiling: B.summary };
  } catch { return reject(); }
}
