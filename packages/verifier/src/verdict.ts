import {
  ACCOUNT_WASM_HASH, LEDGERS_PER_DAY, MAX_RULE_IDS, SPENDING_LIMIT_POLICY, WEBAUTHN_VERIFIER, XLM_SAC,
} from './constants';
import { signerKey } from './keys';
import type { DecodedRule, Evidence, ReadState, ReasonCode, RuleEvidence, SpendingLimit, Verdict, VerifyInput } from './types';

const ERRORS: Record<ReasonCode, string> = {
  untrusted_account: '403: untrusted account',
  rules_unreadable: '403: rules unreadable',
  unbounded_agent: '403: unbounded agent',
  no_human_owner: '403: no human owner',
};

export interface DecideOptions { ceilingStroops: bigint }

function isExpired(rule: DecodedRule, ledger: number): boolean {
  return rule.validUntil !== null && rule.validUntil < ledger;
}

function ruleEvidence(rule: DecodedRule, read: ReadState): RuleEvidence {
  return {
    id: rule.id,
    contextType: rule.contextType,
    target: rule.target,
    signerKeys: rule.signers.map(signerKey),
    policies: rule.policies,
    validUntil: rule.validUntil,
    expired: isExpired(rule, read.ledger),
    limit: read.limits.get(rule.id) ?? null,
  };
}

function isBounded(rule: RuleEvidence, ceiling: bigint): boolean {
  if (rule.contextType !== 'CallContract' || rule.target !== XLM_SAC) return false;
  if (!rule.policies.includes(SPENDING_LIMIT_POLICY) || rule.limit === null) return false;
  const daily = dailyEquivalent(rule.limit);
  return daily !== null && daily <= ceiling;
}

export function dailyEquivalent(limit: SpendingLimit): bigint | null {
  const amount = BigInt(limit.spendingLimitStroops);
  if (limit.periodLedgers <= 0 || amount <= 0n) return null;
  return amount * BigInt(Math.ceil(LEDGERS_PER_DAY / limit.periodLedgers));
}

export function decide(read: ReadState, input: VerifyInput, opts: DecideOptions): Verdict {
  const rules = read.rules.map((r) => ruleEvidence(r, read));
  const evidence: Evidence = {
    account: read.account,
    ledger: read.ledger,
    wasmHash: read.instance?.wasmHash ?? null,
    nextId: read.instance?.nextId ?? null,
    count: read.instance?.count ?? null,
    rules,
    agentKeys: input.agentKeys,
    signedRuleIds: input.ruleIds,
    failedRuleId: null,
  };
  const refuse = (reason: ReasonCode, failedRuleId: number | null = null): Verdict => ({
    ok: false, reason, error: ERRORS[reason], evidence: { ...evidence, failedRuleId },
  });

  if (read.instance === null || read.instance.wasmHash !== ACCOUNT_WASM_HASH) return refuse('untrusted_account');

  const { nextId, count } = read.instance;
  if (nextId === null || count === null || nextId > MAX_RULE_IDS) return refuse('rules_unreadable');
  if (!read.complete || read.rules.length !== count) return refuse('rules_unreadable');
  for (const r of rules) {
    if (r.policies.includes(SPENDING_LIMIT_POLICY) && r.limit === null) return refuse('rules_unreadable', r.id);
  }

  const agent = new Set(input.agentKeys);
  const holdsAgent = (r: RuleEvidence): boolean => r.signerKeys.some((k) => agent.has(k));
  const live = rules.filter((r) => !r.expired);
  if (!live.some(holdsAgent)) return refuse('unbounded_agent');
  // A policy-only rule has no signers, so any caller can spend through it, the agent included.
  const agentRules = live.filter((r) => holdsAgent(r) || (r.signerKeys.length === 0 && r.policies.length > 0));
  for (const r of agentRules) {
    if (!isBounded(r, opts.ceilingStroops)) return refuse('unbounded_agent', r.id);
  }
  // The rules this payment signed with are what authorise it on chain: each must be one checked above.
  if (input.ruleIds.length === 0) return refuse('unbounded_agent');
  const unchecked = input.ruleIds.find((id) => !agentRules.some((r) => r.id === id));
  if (unchecked !== undefined) return refuse('unbounded_agent', unchecked);
  // The agent chooses which of its rules pays, so their daily caps add up.
  const total = agentRules.reduce((sum, r) => sum + (r.limit === null ? 0n : (dailyEquivalent(r.limit) ?? 0n)), 0n);
  if (total > opts.ceilingStroops) return refuse('unbounded_agent');

  const owner = read.rules.some((rule) => {
    if (isExpired(rule, read.ledger) || rule.contextType !== 'Default') return false;
    const hasPasskey = rule.signers.some((s) => s.kind === 'External' && s.verifier === WEBAUTHN_VERIFIER);
    return hasPasskey && !rule.signers.map(signerKey).some((k) => agent.has(k));
  });
  if (!owner) return refuse('no_human_owner');

  return { ok: true, evidence };
}
