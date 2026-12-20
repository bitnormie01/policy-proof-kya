import { Address, StrKey, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { setupAuthorizationIsRootOnly, SETUP_ADMIN_AUTH_LEDGERS, setupAuthorizationLedgerWindow } from '../browser/native-setup.js';

// Public XDR shape only. No credentials, assertions, envelope, or contract invocation.
function node(label: string, targetByte: number, subInvocations: xdr.SorobanAuthorizedInvocation[] = []) {
  const contract = new Address(StrKey.encodeContract(new Uint8Array(32).fill(targetByte)));
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({
      contractAddress:contract.toScAddress(),functionName:label,args:[],
    })),subInvocations,
  });
}

describe('pinned setup authorization tree shape', () => {
  it('accepts a root-only authorization shape without any contract or native execution', () => {
    expect(setupAuthorizationIsRootOnly(node('add_context_rule',31))).toBe(true);
  });
  it('rejects even a policy install child: direct-invoker auth is not in the owner signature tree', () => {
    expect(setupAuthorizationIsRootOnly(node('add_context_rule',31,[node('install',32)]))).toBe(false);
  });
  it('rejects a deeper tree without rewriting it', () => {
    const tree = node('add_context_rule',31,[node('install',32,[node('read',33)])]);
    const original = tree.toXdr('base64');
    expect(setupAuthorizationIsRootOnly(tree)).toBe(false);
    expect(tree.toXdr('base64')).toBe(original);
  });
});

describe('fixed Testnet admin authorization ledger lifetime', () => {
  it('allows an exact 12-ledger expiry and refuses mismatched, enlarged or expired authority', () => {
    expect(SETUP_ADMIN_AUTH_LEDGERS).toBe(12);
    expect(setupAuthorizationLedgerWindow(100,112,100)).toBe(true);
    expect(setupAuthorizationLedgerWindow(100,112,111)).toBe(true);
    expect(setupAuthorizationLedgerWindow(100,111,100)).toBe(false);
    expect(setupAuthorizationLedgerWindow(100,113,100)).toBe(false);
    expect(setupAuthorizationLedgerWindow(100,112,112)).toBe(false);
    expect(setupAuthorizationLedgerWindow(100,112,99)).toBe(false);
  });
  it('fails closed on zero, overflow or invalid ledger numbers', () => {
    expect(setupAuthorizationLedgerWindow(0,12,0)).toBe(false);
    expect(setupAuthorizationLedgerWindow(0xfffffff4,0x100000000,0xfffffff4)).toBe(false);
    expect(setupAuthorizationLedgerWindow(0xfffffff3,0xffffffff,0xfffffffe)).toBe(true);
    expect(setupAuthorizationLedgerWindow(10,22,NaN)).toBe(false);
    expect(setupAuthorizationLedgerWindow(10,22,10.5)).toBe(false);
  });
});
