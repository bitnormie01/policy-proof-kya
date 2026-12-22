import {
  ACCOUNT_WASM_HASH, LEDGERS_PER_DAY, MAX_RULE_IDS, SPENDING_LIMIT_POLICY, WEBAUTHN_VERIFIER, XLM_SAC,
} from './constants';
import { signerKey } from './keys';
import type {
  DecodedRule, Evidence, ReadState, ReasonCode, RuleEvidence, SignerRef, SpendingLimit, Verdict, VerifyInput,
} from './types';

const ERRORS: Record<ReasonCode, string> = {
  untrusted_account: '403: untrusted account',
  rules_unreadable: '403: rules unreadable',
  unbounded_agent: '403: unbounded agent',
  no_agent_rule: '403: no agent rule',
  no_human_owner: '403: no human owner',
  unproven_history: '403: unproven history',
};

export interface DecideOptions {
  ceilingStroops: bigint;
  /** The token contract the caps must be on: the asset the merchant is paid in. Defaults to XLM. */
  asset?: string;
}

/** Stroops (7 decimal places) as a plain decimal, for messages. */
export function formatAmount(stroops: bigint): string {
  const whole = stroops / 10_000_000n;
  const fraction = (stroops % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '');
  return fraction === '' ? `${whole}` : `${whole}.${fraction}`;
}

export function dailyEquivalent(limit: SpendingLimit): bigint | null {
  const amount = BigInt(limit.spendingLimitStroops);
  if (limit.periodLedgers <= 0 || amount <= 0n) return null;
  return amount * BigInt(Math.ceil(LEDGERS_PER_DAY / limit.periodLedgers));
}

// The P-256 field and curve constant, to test that a public key is a point on the curve: y² = x³ − 3x + b.
const P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;

/**
 * A key the WebAuthn verifier could accept a signature from. Junk bytes would count as an "owner" who can never
 * revoke anything. A real point proves no more than that: nobody can tell who, if anyone, holds its secret.
 */
function isPasskey(signer: SignerRef): boolean {
  if (signer.kind !== 'External' || signer.verifier !== WEBAUTHN_VERIFIER) return false;
  if (signer.keyData.length < 65 || signer.keyData[0] !== 0x04) return false;
  const coordinate = (from: number): bigint =>
    signer.keyData.subarray(from, from + 32).reduce((n, byte) => (n << 8n) | BigInt(byte), 0n);
  const x = coordinate(1);
  const y = coordinate(33);
  return x < P && y < P && (y * y - (x * x * x - 3n * x + B)) % P === 0n;
}

type Assessment = Pick<RuleEvidence, 'status' | 'why' | 'dailyStroops'>;

/**
 * Sorts one rule into "only the passkey can use it", "capped transfers of the asset" or "open".
 * Anything this code does not positively recognise is open: a new kind of rule must fail closed.
 */
function assessRule(rule: DecodedRule, read: ReadState, agent: Set<string>, asset: string): Assessment {
  const is = (status: RuleEvidence['status'], why: string, daily: bigint | null = null): Assessment =>
    ({ status, why, dailyStroops: daily === null ? null : daily.toString() });
  if (rule.validUntil !== null && rule.validUntil < read.ledger) {
    return is('expired', `Expired at ledger ${rule.validUntil}; the chain refuses it.`);
  }

  // Only the pinned spending-limit policy is understood. Any other policy is code that, not this list of
  // keys, decides who may use the rule, so the rule could be open to anyone.
  const unknownPolicy = rule.policies.some((p) => p !== SPENDING_LIMIT_POLICY);
  if (unknownPolicy) return is('open', 'Carries a policy this merchant does not know, which can decide who may use it.');

  const passkeyOnly = rule.signers.length > 0 && rule.signers.every(isPasskey)
    && !rule.signers.some((s) => agent.has(signerKey(s)));
  if (passkeyOnly) return is('owner', 'Only the passkey can use this rule.');

  const capped = rule.policies.length === 1;
  if (rule.contextType === 'CallContract' && rule.target === asset && capped) {
    const limit = read.limits.get(rule.id) ?? null;
    const daily = limit === null ? null : dailyEquivalent(limit);
    if (daily === null) return is('open', 'Its spending limit cannot be read.');
    return is('capped', `May only transfer the payment asset, at most ${formatAmount(daily)} a day.`, daily);
  }

  if (rule.contextType === 'Default') {
    return is('open', 'No limit: these keys can do anything the account can, including changing its rules.');
  }
  if (rule.contextType === 'CallContract' && rule.target === read.account) {
    return is('open', 'Lets these keys call the account itself, so they can rewrite its rules or move its funds.');
  }
  if (rule.contextType === 'CallContract' && rule.target === asset) {
    return is('open', 'No spending limit on the payment asset.');
  }
  return is('open', 'Not a capped transfer of the payment asset.');
}

function ruleEvidence(rule: DecodedRule, read: ReadState, agent: Set<string>, asset: string): RuleEvidence {
  return {
    id: rule.id,
    name: rule.name,
    contextType: rule.contextType,
    target: rule.target,
    signerKeys: rule.signers.map(signerKey),
    passkeySigners: rule.signers.filter(isPasskey).map(signerKey),
    policies: rule.policies,
    validUntil: rule.validUntil,
    expired: rule.validUntil !== null && rule.validUntil < read.ledger,
    limit: read.limits.get(rule.id) ?? null,
    ...assessRule(rule, read, agent, asset),
  };
}

/**
 * The account-level question, plus (when `payment` is given) whether this payment's own keys and rules
 * are among the capped ones. Every live rule has to be passkey-only or capped, whoever holds its keys:
 * a second key is as good a way out of the account as the first.
 */
function evaluate(read: ReadState, payment: VerifyInput | null, opts: DecideOptions): Verdict {
  const asset = opts.asset ?? XLM_SAC;
  const agent = new Set(payment?.agentKeys ?? []);
  const rules = read.rules.map((r) => ruleEvidence(r, read, agent, asset));
  const live = rules.filter((r) => !r.expired);
  const capped = live.filter((r) => r.status === 'capped');
  const total = capped.reduce((sum, r) => sum + BigInt(r.dailyStroops ?? '0'), 0n);
  const evidence: Evidence = {
    account: read.account,
    ledger: read.ledger,
    wasmHash: read.instance?.wasmHash ?? null,
    nextId: read.instance?.nextId ?? null,
    count: read.instance?.count ?? null,
    asset,
    ceilingStroops: opts.ceilingStroops.toString(),
    dailyTotalStroops: read.complete ? total.toString() : null,
    rules,
    agentKeys: payment?.agentKeys ?? [],
    signedRuleIds: payment?.ruleIds ?? [],
    failedRuleId: null,
  };
  const refuse = (reason: ReasonCode, detail: string, failedRuleId: number | null = null): Verdict => ({
    ok: false, reason, error: ERRORS[reason], detail, evidence: { ...evidence, failedRuleId },
  });

  if (read.instance === null) return refuse('untrusted_account', 'This address is not a smart-account contract.');
  if (read.instance.wasmHash !== ACCOUNT_WASM_HASH) {
    return refuse('untrusted_account', 'The account runs contract code this merchant has not reviewed.');
  }

  const { nextId, count } = read.instance;
  if (nextId === null || count === null || nextId > MAX_RULE_IDS) {
    return refuse('rules_unreadable', `The account's rules cannot be listed (at most ${MAX_RULE_IDS} rule ids).`);
  }
  if (!read.complete || read.rules.length !== count) {
    return refuse('rules_unreadable', 'Not every rule on the account could be read.');
  }
  for (const r of live) {
    if (r.policies.includes(SPENDING_LIMIT_POLICY) && r.limit === null) {
      return refuse('rules_unreadable', `The spending limit of rule ${r.id} could not be read.`, r.id);
    }
  }

  const open = live.find((r) => r.status === 'open');
  if (open) return refuse('unbounded_agent', `Rule ${open.id} "${open.name}": ${open.why}`, open.id);

  if (payment !== null) {
    const usable = capped.filter((r) => r.signerKeys.some((k) => agent.has(k)));
    if (usable.length === 0) return refuse('unbounded_agent', 'The key that signed this payment is in no capped rule.');
    if (payment.ruleIds.length === 0) return refuse('unbounded_agent', 'The payment names no rule.');
    const unchecked = payment.ruleIds.find((id) => !usable.some((r) => r.id === id));
    if (unchecked !== undefined) {
      return refuse('unbounded_agent', `The payment is signed under rule ${unchecked}, not a capped rule of that key.`, unchecked);
    }
  } else if (capped.length === 0) {
    return refuse('no_agent_rule', 'No rule lets an agent pay from this account under a cap.');
  }

  // Each rule has its own allowance and an agent may hold any of their keys, so the daily caps add up.
  const ceiling = opts.ceilingStroops;
  if (total > ceiling) {
    const single = capped.find((r) => BigInt(r.dailyStroops ?? '0') > ceiling);
    return refuse('unbounded_agent', `The daily caps add up to ${formatAmount(total)}; this merchant accepts `
      + `at most ${formatAmount(ceiling)}.`, single?.id ?? null);
  }

  const owner = live.some((r) => r.status === 'owner' && r.contextType === 'Default'
    && r.policies.length === 0 && r.validUntil === null);
  if (!owner) {
    return refuse('no_human_owner', 'No lasting Default rule is held by a passkey alone, so nobody can revoke the agent.');
  }

  return { ok: true, evidence };
}

/** For a refusal made before the account was read. */
export function unreadEvidence(input: VerifyInput, opts: DecideOptions): Evidence {
  return {
    account: input.account, ledger: 0, wasmHash: null, nextId: null, count: null, asset: opts.asset ?? XLM_SAC,
    ceilingStroops: opts.ceilingStroops.toString(), dailyTotalStroops: null, rules: [],
    agentKeys: input.agentKeys, signedRuleIds: input.ruleIds, failedRuleId: null,
  };
}

/** A passing view of the rules does not count for an account whose history does not hold up. */
export function refuseHistory(evidence: Evidence, detail: string): Verdict {
  return { ok: false, reason: 'unproven_history', error: ERRORS.unproven_history, detail, evidence };
}

/** The verdict on one signed payment. */
export function decide(read: ReadState, input: VerifyInput, opts: DecideOptions): Verdict {
  return evaluate(read, input, opts);
}

/** The verdict on an account before any payment: would a capped agent of this account be served? */
export function assessAccount(read: ReadState, opts: DecideOptions): Verdict {
  return evaluate(read, null, opts);
}
