import { StrKey } from '@stellar/stellar-sdk';

export const LAB_BASE = 'https://lab.stellar.org/r/testnet';
const HORIZON_BASE = 'https://horizon-testnet.stellar.org';
const TX_HASH = /^[0-9a-f]{64}$/;

export function labContractUrl(contractId: string): string {
  if (!StrKey.isValidContract(contractId)) throw new Error('Invalid contract ID');
  return LAB_BASE + '/contract/' + contractId;
}

export function horizonAccountUrl(accountId: string): string {
  if (!StrKey.isValidEd25519PublicKey(accountId)) throw new Error('Invalid account ID');
  return HORIZON_BASE + '/accounts/' + accountId;
}

export function horizonTxUrl(hash: string): string {
  if (hash.length !== 64 || !TX_HASH.test(hash)) throw new Error('Invalid transaction hash');
  return HORIZON_BASE + '/transactions/' + hash;
}

export function labLine(label: string, url: string, rawId: string): string {
  return label + ': ' + url + ' (' + rawId + ')';
}
