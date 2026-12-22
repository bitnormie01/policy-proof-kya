import { StrKey } from '@stellar/stellar-sdk';

export const PRICE_STROOPS = '1000000';
export const DEFAULT_PORT = 4021;
export const DEFAULT_FACILITATOR_PORT = 4022;
export const DEFAULT_FACILITATOR_URL = 'http://localhost:4022';
export const DEFAULT_MAX_TRANSACTION_FEE_STROOPS = 2000000;

export type Env = Record<string, string | undefined>;

export interface MerchantConfig {
  port: number;
  payTo: string;
  facilitatorUrl: string;
  rpcUrl: string | undefined;
  ceilingStroops: bigint | undefined;
  /** Token contract the merchant is paid in, and that the caps must be on. XLM when unset. */
  asset?: string;
}

export interface FacilitatorConfig {
  port: number;
  secretKey: string;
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

export function loadConfig(env: Env = process.env): MerchantConfig {
  const payTo = env.MERCHANT_PAY_TO;
  if (payTo === undefined || !StrKey.isValidEd25519PublicKey(payTo)) {
    throw new Error('MERCHANT_PAY_TO must be a Stellar G-address');
  }
  const ceilingRaw = env.MAX_DAILY_LIMIT_STROOPS;
  let ceilingStroops: bigint | undefined;
  if (!blank(ceilingRaw)) {
    if (ceilingRaw === undefined || !/^[1-9][0-9]*$/.test(ceilingRaw)) {
      throw new Error('MAX_DAILY_LIMIT_STROOPS must be a positive whole number of stroops');
    }
    ceilingStroops = BigInt(ceilingRaw);
  }
  const asset = readOptional(env, 'PAYMENT_ASSET');
  if (asset !== undefined && !StrKey.isValidContract(asset)) {
    throw new Error('PAYMENT_ASSET must be a token contract C-address');
  }
  return {
    ...(asset === undefined ? {} : { asset }),
    port: readPort(env, 'PORT', DEFAULT_PORT),
    payTo,
    facilitatorUrl: readOptional(env, 'X402_FACILITATOR_URL') ?? DEFAULT_FACILITATOR_URL,
    rpcUrl: readOptional(env, 'STELLAR_RPC_URL'),
    ceilingStroops,
  };
}

export function loadFacilitatorConfig(env: Env = process.env): FacilitatorConfig {
  const secretKey = env.FACILITATOR_SECRET_KEY;
  if (secretKey === undefined || !StrKey.isValidEd25519SecretSeed(secretKey)) {
    throw new Error('FACILITATOR_SECRET_KEY must be a Stellar secret seed');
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
    rpcUrl: readOptional(env, 'STELLAR_RPC_URL'),
    maxTransactionFeeStroops,
  };
}
