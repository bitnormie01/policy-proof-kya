// The buyers the demo builds itself, to show what the shop refuses. Their owners are software keys.
import { Address, Keypair, xdr } from '@stellar/stellar-sdk';
import {
  accountConstructorArgs, addRuleCall, cappedRuleArgs, createAccount, deployAccount, ed25519Signer, mintTestAsset,
  i128, passkeySigner, prepareOwnerCall, revokeRuleCall, ruleIdOf, server, signedCall, softwarePasskey, submit,
  unlimitedRuleArgs, type OwnerCall, type Sent,
} from '@ppkya/account';
import { ACCOUNT_WASM_HASH } from '@ppkya/verifier';
import { CAP, UNIT, type World } from './world.js';

export interface BuiltAccount {
  account: string;
  cappedRuleId: number;
  spare?: { key: Keypair; ruleId: number };
  transactions: Record<string, string>;
}

/** An account whose agent is properly capped, optionally with a second, unlimited key: the hidden way out. */
export async function cappedAccount(world: World, spare: boolean): Promise<BuiltAccount> {
  const passkey = softwarePasskey();
  const owner = passkeySigner(passkey.spki, passkey.credentialId);
  const { contractId, hash } = await createAccount(world.deployer, owner);
  const transactions: Record<string, string> = { deploy: hash };
  transactions.fund = (await mintTestAsset(world.issuer, world.asset, contractId, 100n * UNIT)).hash;
  const add = async (args: Parameters<typeof addRuleCall>[1], name: string): Promise<number> => {
    const approval = await prepareOwnerCall(world.deployer, contractId, owner, addRuleCall(contractId, args));
    const sent = await approval.submit(passkey.assert(approval.challenge));
    transactions[name] = sent.hash;
    return ruleIdOf(sent);
  };
  const cappedRuleId = await add(cappedRuleArgs('agent', ed25519Signer(world.agentKey), CAP, world.asset), 'cap');
  const built: BuiltAccount = { account: contractId, cappedRuleId, transactions };
  if (spare) {
    const key = Keypair.random();
    built.spare = { key, ruleId: await add(unlimitedRuleArgs('spare key', ed25519Signer(key)), 'spareKey') };
  }
  return built;
}

/** An account where the agent holds the only key and can spend everything. */
export async function soleKeyAccount(world: World): Promise<BuiltAccount> {
  const { contractId, hash } = await deployAccount(
    world.deployer, ACCOUNT_WASM_HASH, accountConstructorArgs(ed25519Signer(world.agentKey)),
  );
  const fund = await mintTestAsset(world.issuer, world.asset, contractId, 100n * UNIT);
  return { account: contractId, cappedRuleId: 0, transactions: { deploy: hash, fund: fund.hash } };
}

/**
 * An account whose rules look clean, but which gave `spender` an allowance while a loose rule existed. The
 * loose rule is gone again; the allowance is not.
 */
export async function allowanceAccount(world: World): Promise<BuiltAccount & { spender: Keypair }> {
  const passkey = softwarePasskey();
  const owner = passkeySigner(passkey.spki, passkey.credentialId);
  const { contractId, hash } = await createAccount(world.deployer, owner);
  const transactions: Record<string, string> = { deploy: hash };
  const change = async (name: string, call: OwnerCall): Promise<Sent> => {
    const approval = await prepareOwnerCall(world.deployer, contractId, owner, call);
    const sent = await approval.submit(passkey.assert(approval.challenge));
    transactions[name] = sent.hash;
    return sent;
  };
  transactions.fund = (await mintTestAsset(world.issuer, world.asset, contractId, 100n * UNIT)).hash;
  const cappedRuleId = ruleIdOf(await change('cap', addRuleCall(contractId,
    cappedRuleArgs('agent', ed25519Signer(world.agentKey), CAP, world.asset))));
  const spareKey = Keypair.random();
  const spender = Keypair.random();
  const spare = ruleIdOf(await change('spareKey', addRuleCall(contractId,
    unlimitedRuleArgs('spare key', ed25519Signer(spareKey)))));
  // About two months, so that a recorded run can still be checked.
  const expires = (await server.getLatestLedger()).sequence + 1_000_000;
  transactions.approve = (await submit(world.deployer, await signedCall(
    { account: contractId, key: spareKey, ruleId: spare }, world.asset, 'approve', [
      new Address(contractId).toScVal(), new Address(spender.publicKey()).toScVal(), i128(50n * UNIT),
      xdr.ScVal.scvU32(expires),
    ],
  ))).hash;
  await change('revokeSpare', revokeRuleCall(contractId, spare));
  return { account: contractId, cappedRuleId, spender, transactions };
}
