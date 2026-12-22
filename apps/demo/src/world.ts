// The demo's Testnet world: throwaway funded keys, a test asset, and the three services on localhost.
import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { Keypair } from '@stellar/stellar-sdk';
import type { Express } from 'express';
import { createTestAsset, fundedKeypair, trustAsset } from '@ppkya/account';
import { createFacilitator, createShop } from '@ppkya/merchant';
import { OwnerConsole, createOwnerApp } from '@ppkya/owner';
import { DEFAULT_RPC_URL } from '@ppkya/verifier';

export const UNIT = 10_000_000n;
export const ASSET_CODE = 'TESTUSD';
export const CAP = 5n * UNIT;
export const CEILING = 5n * UNIT;
export const PRICE = 1_000_000n; // 0.1
export const TAB_LIMIT = UNIT;
// Testnet state rent makes a smart-account payment cost several XLM in fees (53 to 61 XLM for an account's
// first payment when measured), far above the facilitator's 0.2 XLM default. Friendbot XLM pays for it.
const MAX_FEE_STROOPS = 1_000_000_000;

export const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
export const AGENT_FILE = `${ROOT}demo-output/agent.json`;
export const TAB_FILE = `${ROOT}demo-output/tabs.json`;
const HISTORY_FILE = `${ROOT}demo-output/history.json`;

export async function listen(app: Express, port: number, servers: Server[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const running = app.listen(port, 'localhost', (error?: Error) => {
      const bound = running.address();
      if (error || bound === null || typeof bound !== 'object') return reject(error ?? new Error('no port'));
      servers.push(running);
      // Passkeys need a domain name, so the pages are opened on localhost, never 127.0.0.1.
      resolve(`http://localhost:${bound.port}`);
    });
  });
}

export async function createWorld(servers: Server[], ports: { owner: number; seller: number }, log: (line: string) => void) {
  // Git-ignored, so a fresh clone does not have it.
  mkdirSync(`${ROOT}demo-output`, { recursive: true });
  for (const file of [TAB_FILE, HISTORY_FILE, AGENT_FILE, `${ROOT}demo-output/agent-tabs`]) {
    rmSync(file, { force: true, recursive: true });
  }

  log('Funding throwaway Testnet accounts with Friendbot…');
  // The owner console has its own fee payer, so a click there cannot collide with the demo's transactions.
  const [deployer, ownerFees, facilitatorKey, merchant, issuer] = await Promise.all(
    [fundedKeypair(), fundedKeypair(), fundedKeypair(), fundedKeypair(), fundedKeypair()],
  );
  const agentKey = Keypair.random();
  log(`Issuing ${ASSET_CODE}, a test asset with no value…`);
  const { asset, contractId } = await createTestAsset(issuer, ASSET_CODE);
  await trustAsset(merchant, asset);

  const quiet = (line: string): void => {
    if (process.env.DEBUG) console.log(`    [server] ${line}`);
  };
  const facilitatorToken = randomBytes(32).toString('hex');
  const facilitatorUrl = await listen(createFacilitator({
    port: 0, secretKey: facilitatorKey.secret(), authToken: facilitatorToken, rpcUrl: DEFAULT_RPC_URL, maxTransactionFeeStroops: MAX_FEE_STROOPS,
  }, quiet), 0, servers);

  const shop = createShop({
    port: ports.seller,
    payTo: merchant.publicKey(),
    facilitatorUrl,
    facilitatorToken,
    rpcUrl: undefined,
    ceilingStroops: CEILING,
    asset: contractId,
    assetLabel: ASSET_CODE,
    priceStroops: PRICE,
    tabLimitStroops: TAB_LIMIT,
    tabFile: TAB_FILE,
    historyFile: HISTORY_FILE,
  }, { log: quiet });
  const sellerUrl = await listen(shop.app, ports.seller, servers);

  const owner = new OwnerConsole({
    deployer: ownerFees,
    issuer,
    asset: contractId,
    assetLabel: ASSET_CODE,
    ceilingStroops: CEILING,
    startingBalanceStroops: 20n * UNIT,
    agentKey: agentKey.publicKey(),
  });
  const ownerUrl = await listen(createOwnerApp(owner), ports.owner, servers);

  return { deployer, issuer, merchant, agentKey, asset: contractId, owner, ownerUrl, sellerUrl, facilitatorUrl, facilitatorToken };
}

export type World = Awaited<ReturnType<typeof createWorld>>;
