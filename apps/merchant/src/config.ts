import { StrKey } from '@stellar/stellar-sdk';

export const PRICE_STROOPS = '1000000';
export const DEFAULT_PORT = 4021;
export const DEFAULT_FACILITATOR_PORT = 4022;
export const DEFAULT_FACILITATOR_URL = 'http://127.0.0.1:4022';
export const DEFAULT_MAX_TRANSACTION_FEE_STROOPS = 2000000;
export const DEFAULT_TAB_LIMIT_STROOPS = 10000000n;
/** About 150 ledgers. The facilitator refuses authorisations that live longer than the price terms say. */
export const DEFAULT_TAB_LIFETIME_SECONDS = 900;

export type Env = Record<string, string | undefined>;

export interface MerchantConfig {
  port: number;
  payTo: string;
  facilitatorUrl: string;
  /** Shared with the facilitator, which pays fees only for callers that show it. */
  facilitatorToken?: string;
  rpcUrl: string | undefined;
  ceilingStroops: bigint | undefined;
  /** Token contract the merchant is paid in, and that the caps must be on. XLM when unset. */
  asset?: string;
  assetLabel?: string;
  priceStroops?: bigint;
  /** The most one account may owe on a tab. */
  tabLimitStroops?: bigint;
  tabLifetimeSeconds?: number;
  /** Where unsettled tab authorisations are kept. */
  tabFile?: string;
  /** Where the history established for each enrolled buyer is kept. */
  historyFile?: string;
}

export interface FacilitatorConfig {
  port: number;
  secretKey: string;
  /** Required on /verify and /settle: whoever can call them spends the fee payer's money. */
  authToken: string;
  rpcUrl: string | undefined;
  maxTransactionFeeStroops: number;
}

function blank(value: string | undefined): boolean {
  return value === undefined || value.trim() === '';
}

function readPort(env: Env, name: string, fallback: number): number {
  const raw = env[name];
  if (blank(raw)) return fallback;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`${name} must be a port number from 0 to 65535`);
  }
  return port;
}

function readOptional(env: Env, name: string): string | undefined {
  const raw = env[name];
  return blank(raw) ? undefined : raw;
}

function readStroops(env: Env, name: string): bigint | undefined {
  const raw = env[name];
  if (raw === undefined || blank(raw)) return undefined;
  if (!/^[1-9][0-9]*$/.test(raw)) throw new Error(`${name} must be a positive whole number of stroops`);
  return BigInt(raw);
}

export function loadConfig(env: Env = process.env): MerchantConfig {
  const payTo = env.MERCHANT_PAY_TO;
  if (payTo === undefined || !StrKey.isValidEd25519PublicKey(payTo)) {
    throw new Error('MERCHANT_PAY_TO must be a Stellar G-address');
  }
  const asset = readOptional(env, 'PAYMENT_ASSET');
  if (asset !== undefined && !StrKey.isValidContract(asset)) {
    throw new Error('PAYMENT_ASSET must be a token contract C-address');
  }
  const assetLabel = readOptional(env, 'PAYMENT_ASSET_LABEL');
  const tabLimit = readStroops(env, 'TAB_LIMIT_STROOPS');
  return {
    ...(asset === undefined ? {} : { asset }),
    ...(assetLabel === undefined ? {} : { assetLabel }),
    ...(tabLimit === undefined ? {} : { tabLimitStroops: tabLimit }),
    tabFile: readOptional(env, 'TAB_FILE') ?? 'demo-output/tabs.json',
    historyFile: readOptional(env, 'HISTORY_FILE') ?? 'demo-output/history.json',
    port: readPort(env, 'PORT', DEFAULT_PORT),
    payTo,
    facilitatorUrl: readOptional(env, 'X402_FACILITATOR_URL') ?? DEFAULT_FACILITATOR_URL,
    ...(blank(env.FACILITATOR_AUTH_TOKEN) ? {} : { facilitatorToken: env.FACILITATOR_AUTH_TOKEN as string }),
    rpcUrl: readOptional(env, 'STELLAR_RPC_URL'),
    ceilingStroops: readStroops(env, 'MAX_DAILY_LIMIT_STROOPS'),
  };
}

export function loadFacilitatorConfig(env: Env = process.env): FacilitatorConfig {
  const secretKey = env.FACILITATOR_SECRET_KEY;
  if (secretKey === undefined || !StrKey.isValidEd25519SecretSeed(secretKey)) {
    throw new Error('FACILITATOR_SECRET_KEY must be a Stellar secret seed');
  }
  const authToken = env.FACILITATOR_AUTH_TOKEN;
  if (authToken === undefined || authToken.trim().length < 16) {
    throw new Error('FACILITATOR_AUTH_TOKEN must be at least 16 characters; give the seller the same value');
  }
  const feeRaw = env.MAX_TRANSACTION_FEE_STROOPS;
  let maxTransactionFeeStroops = DEFAULT_MAX_TRANSACTION_FEE_STROOPS;
  if (!blank(feeRaw)) {
    const fee = Number(feeRaw);
    if (!Number.isSafeInteger(fee) || fee <= 0) {
      throw new Error('MAX_TRANSACTION_FEE_STROOPS must be a positive whole number');
    }
    maxTransactionFeeStroops = fee;
  }
  return {
    port: readPort(env, 'FACILITATOR_PORT', DEFAULT_FACILITATOR_PORT),
    secretKey,
    authToken,
    rpcUrl: readOptional(env, 'STELLAR_RPC_URL'),
    maxTransactionFeeStroops,
  };
}
