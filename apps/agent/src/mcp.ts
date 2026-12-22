// The agent's tools over MCP, so that any MCP client (Claude Code, for one) can be the agent.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StrKey } from '@stellar/stellar-sdk';
import { z } from 'zod';
import { formatAmount } from '@ppkya/verifier';
import { ShopAgent } from './client.js';
import { loadAgentConfig } from './env.js';

const server = new McpServer({ name: 'policy-proof-kya-agent', version: '0.1.0' });

// The account may be created after this server starts, so the configuration is read on first use.
let shopper: ShopAgent | undefined;
const agent = (): ShopAgent => (shopper ??= new ShopAgent(loadAgentConfig()));

const reply = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] });
const money = (stroops: string | null) => (stroops === null ? null : formatAmount(BigInt(stroops)));

server.registerTool('my_wallet', {
  description: 'The smart account you pay from: balance, your daily cap, and whether the shop will serve it, rule by rule.',
}, async () => {
  const wallet = await agent().wallet();
  const { verdict } = wallet;
  return reply({
    account: wallet.account,
    yourKey: wallet.agentKey,
    yourRule: wallet.ruleId,
    balance: money(wallet.balance),
    shopWouldServe: verdict.ok,
    refusal: verdict.ok ? undefined : `${verdict.reason}: ${verdict.detail}`,
    rules: verdict.evidence.rules.map((r) => ({ id: r.id, name: r.name, status: r.status, why: r.why })),
  });
});

server.registerTool('shop_terms', {
  description: 'What the shop sells, its price, the currency (a test asset) and how much it lends on a tab.',
}, async () => {
  const shop = await agent().shop();
  return reply({
    item: 'live Stellar Testnet fee report',
    currency: shop.assetLabel,
    price: money(shop.priceStroops),
    tabLimit: money(shop.tabLimitStroops),
    servesAccountsCappedAtMost: `${money(shop.ceilingStroops)} a day`,
  });
});

server.registerTool('buy_report', {
  description: 'Buy one report on your tab. You sign for the new total; no money moves until the shop collects.',
}, async () => {
  const bought = await agent().buyReport();
  return reply(bought.ok ? { ...bought, owed: money(bought.owed) } : bought);
});

server.registerTool('settle_tab', {
  description: 'Ask the shop to collect what you owe now, as one transaction on Testnet.',
}, async () => {
  const result = await agent().settleTab();
  return reply({ ...result, owed: money(result.owed) });
});

server.registerTool('check_transfer', {
  description: 'Ask the network whether your key could move an amount from the account to an address. Nothing is sent.',
  inputSchema: {
    to: z.string().describe('A Stellar address (G… or C…)'),
    amount: z.string().regex(/^\d{1,11}(\.\d{1,7})?$/).describe('Amount in the shop’s currency, such as 50 or 0.5'),
  },
}, async ({ to, amount }) => {
  if (!StrKey.isValidEd25519PublicKey(to) && !StrKey.isValidContract(to)) return reply({ error: 'not a Stellar address' });
  const [whole = '0', fraction = ''] = amount.split('.');
  return reply(await agent().checkTransfer(to, BigInt(whole) * 10_000_000n + BigInt(fraction.padEnd(7, '0'))));
});

await server.connect(new StdioServerTransport());
