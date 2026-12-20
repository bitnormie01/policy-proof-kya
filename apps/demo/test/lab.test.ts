import { describe, expect, it } from 'vitest';
import { LAB_BASE, horizonAccountUrl, horizonTxUrl, labContractUrl, labLine } from '../src/lab.js';

const CONTRACT = 'CC4MVWB4GU2M7HALDMBSIUEY5NDH6POS7AM7FUKPCMYFISTHLM7WJKKR';
const ACCOUNT = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const HASH = 'a'.repeat(64);

describe('fixed Testnet evidence links', () => {
  it('uses the Testnet Lab contract explorer and public Horizon record routes', () => {
    expect(LAB_BASE).toBe('https://lab.stellar.org/r/testnet');
    expect(labContractUrl(CONTRACT)).toBe(LAB_BASE + '/contract/' + CONTRACT);
    expect(horizonAccountUrl(ACCOUNT)).toBe('https://horizon-testnet.stellar.org/accounts/' + ACCOUNT);
    expect(horizonTxUrl(HASH)).toBe('https://horizon-testnet.stellar.org/transactions/' + HASH);
  });

  it('prints the raw ID after the link', () => {
    const url = labContractUrl(CONTRACT);
    expect(labLine('capped account', url, CONTRACT)).toBe('capped account: ' + url + ' (' + CONTRACT + ')');
  });

  it('does not turn malformed strings into URLs', () => {
    expect(() => horizonTxUrl(HASH + '?network=public')).toThrow('Invalid transaction hash');
    expect(() => horizonTxUrl(HASH + '\n')).toThrow('Invalid transaction hash');
    expect(() => labContractUrl(ACCOUNT)).toThrow('Invalid contract ID');
    expect(() => horizonAccountUrl(CONTRACT)).toThrow('Invalid account ID');
  });
});
