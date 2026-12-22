// The account owner's side. The server builds each change and pays its fee; only the passkey in the owner's
// browser can authorise it, so the server can change nothing on the account by itself.
import { randomUUID } from 'node:crypto';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import {
  addRuleCall, cappedRuleArgs, createAccount, ed25519Signer, mintTestAsset, passkeySigner, prepareOwnerCall,
  revokeRuleCall, setCapCall, unlimitedRuleArgs, type Approval, type Assertion, type OwnerCall, type Signer,
} from '@ppkya/account';
import { inspectAccount, readBalance, type Verdict } from '@ppkya/verifier';

export interface OwnerConfig {
  /** Pays fees for the account's deployment and changes. */
  deployer: Keypair;
  /** Issues the test asset, to give a new account something to spend. */
  issuer: Keypair;
  asset: string;
  assetLabel: string;
  /** The ceiling of the seller this owner's agent buys from, so the owner sees the same verdict. */
  ceilingStroops: bigint;
  /** What a new account is given. */
  startingBalanceStroops: bigint;
  /** The agent's public key (G…), offered as the key to cap. */
  agentKey?: string;
}

export interface OwnerState {
  asset: string;
  assetLabel: string;
  agentKey: string | null;
  account: string | null;
  /** The transaction that created the account; a seller needs it to enrol the account. */
  createdBy: string | null;
  credentialId: string | null;
  check: { verdict: Verdict; balance: string } | null;
}

export type OwnerAction =
  | { type: 'add_agent'; agentKey: string; capStroops: string }
  /** A rule with no limit, for a throwaway key unless one is named: to show a seller refusing the account. */
  | { type: 'add_unlimited'; agentKey?: string }
  | { type: 'set_cap'; ruleId: number; capStroops: string }
  | { type: 'revoke'; ruleId: number };

export class BadRequest extends Error {}

const positive = (value: unknown): bigint => {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,17}$/.test(value)) throw new BadRequest('give a cap above zero');
  return BigInt(value);
};

const agentSigner = (value: unknown): Signer => {
  if (typeof value !== 'string' || !StrKey.isValidEd25519PublicKey(value)) {
    throw new BadRequest('give the agent’s public key (G…)');
  }
  return ed25519Signer({ rawPublicKey: () => StrKey.decodeEd25519PublicKey(value) } as Keypair);
};

const ruleId = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) throw new BadRequest('choose a rule to change');
  return value;
};

export class OwnerConsole {
  account: string | null = null;
  private owner: Signer | null = null;
  private credentialId: Buffer | null = null;
  private registering = false;
  private readonly pending = new Map<string, Approval>();
  /** Hashes of the changes made so far, for the demo's receipts. */
  readonly transactions: Array<{ action: string; hash: string }> = [];

  constructor(readonly config: OwnerConfig) {}

  async register(spki: Buffer, credentialId: Buffer): Promise<string> {
    if (this.account !== null || this.registering) throw new BadRequest('this console already has an account');
    this.registering = true;
    try {
      const owner = passkeySigner(spki, credentialId);
      const { contractId, hash } = await createAccount(this.config.deployer, owner);
      this.transactions.push({ action: 'create_account', hash });
      const funded = await mintTestAsset(
        this.config.issuer, this.config.asset, contractId, this.config.startingBalanceStroops,
      );
      this.transactions.push({ action: 'fund_account', hash: funded.hash });
      this.owner = owner;
      this.credentialId = credentialId;
      this.account = contractId;
      return contractId;
    } finally {
      this.registering = false;
    }
  }

  private async call(account: string, action: OwnerAction): Promise<OwnerCall> {
    switch (action.type) {
      case 'add_agent':
        return addRuleCall(account, cappedRuleArgs(
          'agent', agentSigner(action.agentKey), positive(action.capStroops), this.config.asset,
        ));
      case 'add_unlimited':
        return addRuleCall(account, unlimitedRuleArgs('spare key',
          action.agentKey === undefined ? ed25519Signer(Keypair.random()) : agentSigner(action.agentKey)));
      case 'set_cap':
        return setCapCall(account, ruleId(action.ruleId), positive(action.capStroops));
      case 'revoke':
        return revokeRuleCall(account, ruleId(action.ruleId));
      default:
        throw new BadRequest('unknown action');
    }
  }

  /** Build one change and say what the passkey has to sign. */
  async prepare(action: OwnerAction): Promise<{ id: string; challenge: Buffer }> {
    if (this.account === null || this.owner === null) throw new BadRequest('create the account first');
    const approval = await prepareOwnerCall(
      this.config.deployer, this.account, this.owner, await this.call(this.account, action),
    );
    const id = randomUUID();
    this.pending.clear();
    this.pending.set(id, {
      challenge: approval.challenge,
      submit: async (assertion) => {
        const sent = await approval.submit(assertion);
        this.transactions.push({ action: action.type, hash: sent.hash });
        return sent;
      },
    });
    return { id, challenge: approval.challenge };
  }

  async approve(id: string, assertion: Assertion): Promise<{ hash: string }> {
    const approval = this.pending.get(id);
    if (approval === undefined) throw new BadRequest('that approval is no longer waiting');
    this.pending.delete(id);
    const { hash } = await approval.submit(assertion);
    return { hash };
  }

  async state(): Promise<OwnerState> {
    const { asset, assetLabel, ceilingStroops, agentKey } = this.config;
    let check: OwnerState['check'] = null;
    if (this.account !== null) {
      const [verdict, balance] = await Promise.all([
        inspectAccount(this.account, { asset, ceilingStroops, timeoutMs: 10_000 }),
        readBalance(asset, this.account),
      ]);
      check = { verdict, balance: balance.toString() };
    }
    return {
      asset,
      assetLabel,
      agentKey: agentKey ?? null,
      account: this.account,
      createdBy: this.transactions.find((t) => t.action === 'create_account')?.hash ?? null,
      credentialId: this.credentialId?.toString('base64url') ?? null,
      check,
    };
  }
}
