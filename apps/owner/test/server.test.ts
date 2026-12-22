import { request } from 'node:http';
import type { AddressInfo, Server } from 'node:net';
import { Keypair } from '@stellar/stellar-sdk';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { OwnerConsole } from '../src/console.js';
import { createOwnerApp } from '../src/server.js';

// Creating and funding an account are chain calls; everything the console refuses, it refuses before them.
vi.mock('@ppkya/account', async (original) => ({
  ...(await original<typeof import('@ppkya/account')>()),
  passkeySigner: () => ({}),
  createAccount: async () => ({ contractId: 'CACCOUNT', hash: 'create-hash' }),
  mintTestAsset: async () => ({ hash: 'mint-hash' }),
}));

const owner = new OwnerConsole({
  deployer: Keypair.random(), issuer: Keypair.random(), asset: 'CASSET', assetLabel: 'TESTUSD',
  ceilingStroops: 1n, startingBalanceStroops: 1n,
});
let server: Server;
let port: number;

function call(path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({
      port, path, method: body === undefined ? 'GET' : 'POST',
      headers: { host: `localhost:${port}`, origin: `http://localhost:${port}`, 'content-type': 'application/json', ...headers },
    }, (res) => {
      let text = '';
      res.on('data', (chunk: Buffer) => { text += chunk.toString(); });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }));
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

beforeAll(async () => {
  server = createOwnerApp(owner).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(() => { server.close(); });

describe('owner console', () => {
  it('answers only to its localhost name and takes changes only from its own page', async () => {
    expect((await call('/', undefined, { host: `evil.example:${port}` })).status).toBe(403);
    expect((await call('/api/actions', {}, { origin: 'https://evil.example' })).status).toBe(403);
  });

  it('changes nothing before there is an account', async () => {
    expect((await call('/api/actions', { type: 'revoke', ruleId: 1 })).status).toBe(400);
  });

  it('keeps one account, and refuses a cap of zero, a bad key and the owner rule', async () => {
    const registration = { publicKey: 'AAAA', credentialId: 'BBBB' };
    expect((await call('/api/register', registration)).body).toContain('CACCOUNT');
    expect((await call('/api/register', registration)).status).toBe(400);
    const agentKey = Keypair.random().publicKey();
    for (const action of [
      { type: 'add_agent', agentKey, capStroops: '0' },
      { type: 'add_agent', agentKey: 'not-a-key', capStroops: '5' },
      { type: 'revoke', ruleId: 0 },
      { type: 'set_cap', ruleId: '2', capStroops: '5' },
      { type: 'something_else' },
    ]) {
      const res = await call('/api/actions', action);
      expect(res.status, JSON.stringify(action)).toBe(400);
    }
    expect((await call('/api/actions/unknown', {
      authenticatorData: 'AA', clientDataJSON: 'AA', signature: 'AA',
    })).status).toBe(400);
  });
});
