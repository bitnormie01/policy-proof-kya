export type ReasonCode = 'untrusted_account' | 'rules_unreadable' | 'unbounded_agent' | 'no_human_owner';
export interface SpendingLimit { spendingLimitStroops: string; periodLedgers: number }
export interface RuleEvidence {
  id: number; contextType: 'Default' | 'CallContract' | 'CreateContract' | 'CreateContractExternalRef';
  target: string | null; signerKeys: string[]; policies: string[]; validUntil: number | null;
  expired: boolean; limit: SpendingLimit | null;
}
export interface Evidence {
  account: string; ledger: number; wasmHash: string | null; nextId: number | null; count: number | null;
  rules: RuleEvidence[]; agentKeys: string[]; signedRuleIds: number[]; failedRuleId: number | null;
}
export type Verdict =
  | { ok: true; evidence: Evidence }
  | { ok: false; reason: ReasonCode; error: string; evidence: Evidence };
export interface DecodedPayment { account: string; asset: string; payTo: string; amount: string; agentKeys: string[]; ruleIds: number[] }
export interface VerifyInput { account: string; agentKeys: string[]; ruleIds: number[] }
export interface VerifyOptions { rpcUrl?: string; timeoutMs?: number; ceilingStroops?: bigint }
export type SignerRef =
  | { kind: 'External'; verifier: string; keyData: Uint8Array }
  | { kind: 'Delegated'; address: string };
export interface DecodedRule {
  id: number; contextType: RuleEvidence['contextType']; target: string | null; name: string;
  signers: SignerRef[]; policies: string[]; validUntil: number | null;
}
export interface InstanceRead { wasmHash: string; nextId: number | null; count: number | null; ledger: number }
export interface ReadState {
  account: string; ledger: number; instance: InstanceRead | null; rules: DecodedRule[];
  complete: boolean; limits: Map<number, SpendingLimit | null>;
}
