import { Address, StrKey, xdr } from '@stellar/stellar-sdk';
import { ED25519_VERIFIER, SPENDING_LIMIT_POLICY, WEBAUTHN_VERIFIER } from '@ppkya/verifier';
import { describe, expect, it } from 'vitest';
import { RULE_ABOVE_CEILING, RULE_CAPPED, XLM_SAC } from '../src/config.js';
import { decodeScopedRuleAtLedger } from '../src/scoped-rule-observation.js';

const address = (s: string) => Address.fromString(s).toScVal();
const symbol = xdr.ScVal.scvSymbol, string = xdr.ScVal.scvString, u32 = xdr.ScVal.scvU32,
  vec = xdr.ScVal.scvVec, bytes = xdr.ScVal.scvBytes;
const pub = Buffer.alloc(32, 5);
const agent = StrKey.encodeEd25519PublicKey(pub);
const ledger = 123456;
const signer = (kind = 'External', verifier = ED25519_VERIFIER, size = 32) =>
  vec([symbol(kind), address(verifier), bytes(Buffer.alloc(size, 5))]);

function fixture(name: string = RULE_CAPPED): xdr.ScMapEntry[] {
  const values = {
    context_type: vec([symbol('CallContract'), address(XLM_SAC)]),
    id: u32(1), name: string(name), policies: vec([address(SPENDING_LIMIT_POLICY)]),
    policy_ids: vec([u32(8)]), signer_ids: vec([u32(7)]), signers: vec([signer()]),
    valid_until: xdr.ScVal.scvVoid(),
  };
  return Object.entries(values).map(([field, val]) => new xdr.ScMapEntry({ key: symbol(field), val }));
}

function read(entries = fixture(), latestLedger = ledger, expectedAgent = agent, role: 'capped' | 'aboveCeiling' = 'capped') {
  const wire = xdr.ScVal.scvMap(entries).toXDR();
  return decodeScopedRuleAtLedger(ledger, { latestLedger, retval: xdr.ScVal.fromXDR(wire) }, role, expectedAgent);
}

describe('pinned scoped rule observation', () => {
  it('decodes both roles without returning a key, rule storage, or authority', () => {
    expect(read()).toEqual({ kind: 'decoded-scoped-rule-only', role: 'capped', ruleId: 1,
      ledger, policyRegistryId: 8, signerRegistryId: 7 });
    expect(read(fixture(RULE_ABOVE_CEILING), ledger, agent, 'aboveCeiling').role).toBe('aboveCeiling');
  });

  it.each([
    [0, vec([symbol('Default')])],
    [0, vec([symbol('CallContract'), address(SPENDING_LIMIT_POLICY)])],
    [0, vec([string('CallContract'), address(XLM_SAC)])],
    [1, xdr.ScVal.scvI32(1)],
    [1, u32(2)],
    [2, symbol(RULE_CAPPED)],
    [2, string(RULE_ABOVE_CEILING)],
    [3, vec([address(ED25519_VERIFIER)])],
    [4, vec([])],
    [5, vec([xdr.ScVal.scvI32(7)])],
    [6, vec([signer(), signer()])],
    [6, vec([signer('Delegated')])],
    [6, vec([signer('External', WEBAUTHN_VERIFIER)])],
    [6, vec([signer('External', ED25519_VERIFIER, 33)])],
    [7, u32(0)],
  ] as const)('rejects invalid tagged value in field %s', (index, val) => {
    const input = fixture();
    input[index] = new xdr.ScMapEntry({ key: input[index].key, val });
    expect(() => read(input)).toThrow('Scoped rule observation refused');
  });

  it('rejects string keys, duplicate/missing fields, alternate order, stale ledger, and mismatched agent', () => {
    const input = fixture();
    input[1] = new xdr.ScMapEntry({ key: string('id'), val: u32(1) });
    for (const invalid of [input, fixture().slice(0, 7), fixture().reverse(), [...fixture().slice(0, 7), fixture()[0]]]) {
      expect(() => read(invalid)).toThrow('Scoped rule observation refused');
    }
    for (const observed of [ledger - 1, ledger + 1, NaN]) expect(() => read(fixture(), observed)).toThrow();
    expect(() => read(fixture(), ledger, StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 6)))).toThrow();
  });
});
