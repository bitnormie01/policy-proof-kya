import { StrKey } from '@stellar/stellar-sdk';
import { ACCOUNT_WASM_HASH, ED25519_VERIFIER, SPENDING_LIMIT_POLICY, WEBAUTHN_VERIFIER } from '@ppkya/verifier';
import { describe, expect, it } from 'vitest';
import { DAILY_ABOVE_CEILING_STROOPS, DAILY_CEILING_STROOPS, LIMIT_PERIOD_LEDGERS, NETWORK,
  RULE_ABOVE_CEILING, RULE_CAPPED, TESTNET_PASSPHRASE, TESTNET_RPC_URL, XLM_SAC } from '../src/config.js';
import { proposalFingerprint, proposalText, setupReceiptText, type PublicProposal, type PublicSetupReceipt } from '../src/packets.js';
import { compareSetupFacts, type SetupChainFacts } from '../src/setup-comparison.js';

const address = (i: number) => StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(i));
const contract = (i: number) => StrKey.encodeContract(new Uint8Array(32).fill(i));
const hash = (i: number) => i.toString(16).padStart(64, '0');
const issued = 1_000_000, now = issued + 9_000;
const proposal: PublicProposal = { version: 1, network: NETWORK, runId: 'a'.repeat(32), issuedAtMs: issued,
  expiresAtMs: issued + 500_000, payTo: address(1), cappedAgent: address(2), aboveCeilingAgent: address(3) };
const packet = (n: number) => ({ account: contract(n), deployTx: hash(2*n), adminTx: hash(2*n+1) });
const A = packet(4), B = packet(5);
const receipt = async () => setupReceiptText({ version: 1, network: NETWORK, runId: proposal.runId,
  proposalSha256: await proposalFingerprint(proposal), capped: A, aboveCeiling: B } satisfies PublicSetupReceipt);
type Row = SetupChainFacts['capped'];
type Rule = Row['state']['rules'][number];
function row(role: 'capped' | 'aboveCeiling'): Row {
  const isA = role === 'capped', p = isA ? A : B, id = isA ? 7 : 14, start = isA ? 10 : 12;
  // These symbols denote only equality of inert domain facts in this one call. No authentication runs.
  const owner: Rule = { id: 0, name: 'default', context: 'Default', target: null, validUntil: null,
    policies: [], signers: [{ kind: 'owner', verifier: WEBAUTHN_VERIFIER, reference: Symbol() }] };
  const agent: Rule = { id, name: isA ? RULE_CAPPED : RULE_ABOVE_CEILING, context: 'CallContract',
    target: XLM_SAC, validUntil: null, signers: [{ kind: 'agent', verifier: ED25519_VERIFIER,
      address: isA ? proposal.cappedAgent : proposal.aboveCeilingAgent }], policies: [{ address: SPENDING_LIMIT_POLICY,
      limit: isA ? DAILY_CEILING_STROOPS : DAILY_ABOVE_CEILING_STROOPS, period: LIMIT_PERIOD_LEDGERS }] };
  return { deployment: { status: 'SUCCESS', hash: p.deployTx, source: address(9), ledger: start,
    order: 1, closedAtMs: issued + (start-9)*1000,
    effects: [{ kind: 'birth', account: p.account, wasm: ACCOUNT_WASM_HASH, initialRules: [owner] }] },
    admin: { status: 'SUCCESS', hash: p.adminTx, source: address(9), ledger: start+1,
      order: 1, closedAtMs: issued + (start-8)*1000, effects: [{ kind: 'install', account: p.account,
        authorizedAccount: p.account, ownerRule: owner.id, authorizers: [...owner.signers],
        installed: agent, returnedRuleId: id }] },
    state: { account: p.account, wasm: ACCOUNT_WASM_HASH, ledger: 14, complete: true,
      activeRuleCount: 2, rules: [agent, owner] } };
}
function sample(): SetupChainFacts { return { origin: TESTNET_RPC_URL, passphrase: TESTNET_PASSPHRASE,
  tip: { ledger: 14, closedAtMs: issued + 5000 }, capped: row('capped'), aboveCeiling: row('aboveCeiling') }; }
function success(tx: Row['admin']) { if (tx.status !== 'SUCCESS') throw Error('fixture'); return tx; }
function birth(r: Row) { const e = success(r.deployment).effects[0]; if (e.kind !== 'birth') throw Error('fixture'); return e; }
function admin(r: Row) { const e = success(r.admin).effects[0]; if (e.kind !== 'install') throw Error('fixture'); return e; }
async function compare(f: SetupChainFacts | null, clock = () => now) {
  return compareSetupFacts(proposalText(proposal), await receipt(), f, clock);
}
const invalid = 'Setup facts unavailable or inconsistent';

describe('offline comparison of normalized setup facts (not live proof)', () => {
  it('emits only account/ledger/observed rule-ID summaries from coherent inputs', async () => {
    await expect(compare(sample())).resolves.toEqual({ kind: 'compared-domain-facts', ledger: 14,
      capped: { account: A.account, ruleId: 7, deployLedger: 10, adminLedger: 11 },
      aboveCeiling: { account: B.account, ruleId: 14, deployLedger: 12, adminLedger: 13 } });
  });
  it('does not accept a packet as proof or a receipt paired to another run', async () => {
    await expect(compare(null)).rejects.toThrow(invalid);
    await expect(compareSetupFacts(proposalText({ ...proposal, runId: 'b'.repeat(32) }),
      await receipt(), sample(), () => now)).rejects.toThrow(invalid);
    await expect(compareSetupFacts(proposalText(proposal), (await receipt()) + '\n', sample(), () => now)).rejects.toThrow(invalid);
  });
  it('rechecks the deadline after reading the receipt; invalid input is not echoed', async () => {
    let count = 0;
    await expect(compare(sample(), () => count++ ? proposal.expiresAtMs : now)).rejects.toThrow(invalid);
    await expect(compareSetupFacts('undisclosed input', '{}', null, () => now)).rejects.toThrow(new Error(invalid));
  });
  const problems: [string, (f: SetupChainFacts) => void][] = [
    ['network', f => { f.passphrase = 'other'; }],
    ['nonofficial origin', f => { f.origin = 'https://invalid.example'; }],
    ['stale tip', f => { f.tip.closedAtMs -= 100_000; }],
    ['future tip', f => { f.tip.closedAtMs = now + 1; }],
    ['unresolved operation', f => { f.capped.admin = { status: 'unresolved' }; }],
    ['failed operation', f => { f.capped.deployment = { status: 'FAILED' }; }],
    ['unavailable provenance', f => { f.aboveCeiling.deployment = { status: 'NOT_FOUND' }; }],
    ['hash substitution', f => { success(f.capped.admin).hash = B.adminTx; }],
    ['before run', f => { success(f.capped.deployment).closedAtMs = issued-1; }],
    ['inverted transactions', f => { success(f.capped.admin).ledger = 9; }],
    ['duplicate position', f => { const tx = success(f.aboveCeiling.deployment); tx.ledger = 10; tx.closedAtMs = issued+1000; }],
    ['unrelated deployer', f => { success(f.aboveCeiling.admin).source = address(8); success(f.aboveCeiling.deployment).source = address(8); }],
    ['wrong birth', f => { birth(f.capped).account = B.account; }],
    ['wrong birth code', f => { birth(f.capped).wasm = hash(0); }],
    ['extra operation', f => { success(f.capped.admin).effects.push(admin(f.capped)); }],
    ['unknown authorizer', f => { admin(f.capped).authorizers = []; }],
    ['wrong owner', f => { admin(f.capped).authorizers = [{ kind: 'owner', reference: Symbol(), verifier: WEBAUTHN_VERIFIER }]; }],
    ['one owner on both', f => {
      const s = birth(f.capped).initialRules[0].signers[0];
      birth(f.aboveCeiling).initialRules[0].signers = [s]; admin(f.aboveCeiling).authorizers = [s];
    }],
    ['wrong admin rule', f => { admin(f.capped).ownerRule = 99; }],
    ['wrong admin target', f => { admin(f.capped).account = B.account; }],
    ['wrong authorized account', f => { admin(f.capped).authorizedAccount = B.account; }],
    ['different returned ID', f => { admin(f.capped).returnedRuleId = 1; }],
    ['partial state', f => { f.aboveCeiling.state.complete = false; }],
    ['different state ledger', f => { f.capped.state.ledger--; }],
    ['different state account', f => { f.capped.state.account = B.account; }],
    ['different current code', f => { f.capped.state.wasm = hash(0); }],
    ['extra current rule', f => { f.capped.state.rules.push(f.capped.state.rules[1]); }],
    ['wrong current cap only', f => { const r = f.capped.state.rules[0]; f.capped.state.rules[0] =
      { ...r, policies: [{ ...r.policies[0], limit: 1n }] }; }],
    ['extra signer', f => { admin(f.capped).installed.signers.push(admin(f.capped).installed.signers[0]); }],
    ['wrong signer', f => { admin(f.capped).installed.signers =
      [{ kind: 'agent', address: proposal.aboveCeilingAgent, verifier: ED25519_VERIFIER }]; }],
    ['wrong verifier', f => { admin(f.aboveCeiling).installed.signers[0].verifier = WEBAUTHN_VERIFIER; }],
    ['wrong asset', f => { admin(f.capped).installed.target = B.account; }],
    ['wrong policy', f => { admin(f.aboveCeiling).installed.policies[0].address = A.account; }],
    ['wrong period', f => { admin(f.aboveCeiling).installed.policies[0].period = 12; }],
    ['both below ceiling', f => { admin(f.aboveCeiling).installed.policies[0].limit = DAILY_CEILING_STROOPS; }],
  ];
  it.each(problems)('rejects %s', async (_label, change) => {
    const f = sample(); change(f); await expect(compare(f)).rejects.toThrow(invalid);
  });
});
