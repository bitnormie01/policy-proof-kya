import { Address, StrKey, xdr } from '@stellar/stellar-sdk';
import { ED25519_VERIFIER, SPENDING_LIMIT_POLICY } from '@ppkya/verifier';
import { RULE_ABOVE_CEILING, RULE_CAPPED, XLM_SAC } from './config.js';

const fields = ['context_type', 'id', 'name', 'policies', 'policy_ids', 'signer_ids', 'signers', 'valid_until'] as const;

type Role = 'capped' | 'aboveCeiling';

function reject(): never { throw new Error('Scoped rule observation refused'); }
function need(condition: unknown): asserts condition { if (!condition) reject(); }

function vector(value: xdr.ScVal, length: number): xdr.ScVal[] {
  need(value.type === 'scvVec' && value.vec?.length === length);
  return value.vec;
}
function symbolIs(value: xdr.ScVal, expected: string): boolean {
  return value.type === 'scvSymbol' && Buffer.from(value.sym.bytes).equals(Buffer.from(expected));
}
function addressIs(value: xdr.ScVal, expected: string): boolean {
  return value.type === 'scvAddress' && Address.fromScVal(value).toString() === expected;
}
function u32(value: xdr.ScVal): number {
  need(value.type === 'scvU32' && Number.isInteger(value.u32) && value.u32 >= 0 && value.u32 <= 0xffffffff);
  return value.u32;
}

// The caller supplies the independently pinned ledger and raw success value of
// get_context_rule(1). Checks shape and consistency only: no provenance, historical
// effects, account binding, or authorization is established by this decoder.
export function decodeScopedRuleAtLedger(
  pinnedLedger: number,
  observation: Readonly<{ latestLedger: number; retval: xdr.ScVal }>,
  role: Role,
  expectedAgent: string,
) {
  try {
    need(Number.isInteger(pinnedLedger) && pinnedLedger > 0 && pinnedLedger <= 0xffffffff &&
      observation.latestLedger === pinnedLedger && (role === 'capped' || role === 'aboveCeiling') &&
      StrKey.isValidEd25519PublicKey(expectedAgent));
    const raw = observation.retval;
    need(raw.type === 'scvMap' && raw.map?.length === fields.length);
    const values = raw.map.map(({ key, val }, index) => {
      need(symbolIs(key, fields[index]));
      return val;
    });
    const [ctx, id, name, policies, policyIds, signerIds, signers, expiry] = values;
    const [contextType, target] = vector(ctx, 2);
    const [signer] = vector(signers, 1), [kind, verifier, key] = vector(signer, 3);
    const expectedName = role === 'capped' ? RULE_CAPPED : RULE_ABOVE_CEILING;
    need(u32(id) === 1 && expiry.type === 'scvVoid' &&
      name.type === 'scvString' && Buffer.from(name.str.bytes).equals(Buffer.from(expectedName)) &&
      symbolIs(contextType, 'CallContract') && addressIs(target, XLM_SAC) &&
      symbolIs(kind, 'External') && addressIs(verifier, ED25519_VERIFIER) &&
      key.type === 'scvBytes' && Buffer.from(key.bytes.toBytes()).equals(StrKey.decodeEd25519PublicKey(expectedAgent)) &&
      addressIs(vector(policies, 1)[0], SPENDING_LIMIT_POLICY));
    return Object.freeze({
      kind: 'decoded-scoped-rule-only' as const, role, ruleId: 1, ledger: pinnedLedger,
      policyRegistryId: u32(vector(policyIds, 1)[0]),
      signerRegistryId: u32(vector(signerIds, 1)[0]),
    });
  } catch { return reject(); }
}
