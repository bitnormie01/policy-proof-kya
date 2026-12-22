// Where the agent finds its key and account: the environment, else the file `pnpm demo` writes.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import type { AgentConfig } from './client.js';

const ROOT = new URL('../../../', import.meta.url);
export const DEFAULT_AGENT_FILE = 'demo-output/agent.json';

interface AgentFile {
  secret?: string;
  account?: string;
  createdBy?: string;
  sellerUrl?: string;
}

export function loadAgentConfig(env: Record<string, string | undefined> = process.env): AgentConfig {
  const path = env.AGENT_FILE ?? fileURLToPath(new URL(DEFAULT_AGENT_FILE, ROOT));
  let file: AgentFile = {};
  try {
    file = JSON.parse(readFileSync(path, 'utf8')) as AgentFile;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const secret = env.AGENT_SECRET ?? file.secret;
  const account = env.AGENT_ACCOUNT ?? file.account;
  if (secret === undefined || !StrKey.isValidEd25519SecretSeed(secret)) {
    throw new Error(`no agent key: run "pnpm demo" first, or set AGENT_SECRET`);
  }
  if (account === undefined || !StrKey.isValidContract(account)) {
    throw new Error('no account: create one in the owner console, or set AGENT_ACCOUNT');
  }
  // The creation transaction belongs to the account in the file, not to one named in the environment.
  const createdBy = env.AGENT_ACCOUNT === undefined ? file.createdBy : env.AGENT_ACCOUNT_CREATED_BY;
  return {
    ...(createdBy === undefined ? {} : { createdBy }),
    key: Keypair.fromSecret(secret),
    account,
    sellerUrl: env.SELLER_URL ?? file.sellerUrl ?? 'http://localhost:4021',
    maxPriceStroops: BigInt(env.AGENT_MAX_PRICE_STROOPS ?? '1000000'),
    // One per account: an authorisation belongs to the account that signed it.
    stateFile: join(dirname(path), 'agent-tabs', `${account}.json`),
  };
}
