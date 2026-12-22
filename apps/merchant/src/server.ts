import { fileURLToPath } from 'node:url';
import express, { type Express, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { HTTPFacilitatorClient } from '@x402/core/server';
import { encodePaymentRequiredHeader } from '@x402/core/http';
import { paymentMiddleware, x402ResourceServer } from '@x402/express';
import { ExactStellarScheme } from '@x402/stellar/exact/server';
import { StrKey, rpc as StellarRpc } from '@stellar/stellar-sdk';
import {
  DEFAULT_CEILING_STROOPS, DEFAULT_RPC_URL, NETWORK, VerifierUnavailableError, XLM_SAC, createHistorySource,
  createRpc, inspectAccount, readBalance, refuseHistory, type HistorySource, type Verdict,
} from '@ppkya/verifier';
import {
  DEFAULT_TAB_LIFETIME_SECONDS, DEFAULT_TAB_LIMIT_STROOPS, PRICE_STROOPS, type MerchantConfig,
} from './config.js';
import { HistoryBook } from './history.js';
import { LEGACY_PAYMENT_HEADER, PAYMENT_HEADER, createGate, defaultGateDeps, type GateDeps } from './gate.js';
import { liveReport } from './report.js';
import { TabBook, type TabDeps } from './tab.js';

export const PAID_PATH = '/paid';
export const TAB_PATH = '/report';

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));
const PAGES = here('../public');
const SHARED_UI = here('../../../packages/ui');
const LOG_LENGTH = 50;

export interface Decision {
  time: string;
  path: string;
  status: number;
  reason: string | null;
  detail: string | null;
  payer: string | null;
}

export interface AppOverrides {
  gateDeps?: GateDeps;
  historySource?: HistorySource;
  payment?: RequestHandler;
  log?: (line: string) => void;
  /** The tab's view of the chain and the facilitator. */
  tabDeps?: Partial<TabDeps>;
  inspect?: (account: string) => Promise<{ verdict: Verdict; balance: bigint | null }>;
  report?: () => Promise<unknown>;
}

function createFacilitatorClient(
  { facilitatorUrl: url, facilitatorToken: token }: Pick<MerchantConfig, 'facilitatorUrl' | 'facilitatorToken'>,
): HTTPFacilitatorClient {
  if (token === undefined) return new HTTPFacilitatorClient({ url });
  const headers = { Authorization: `Bearer ${token}` };
  return new HTTPFacilitatorClient({
    url, createAuthHeaders: async () => ({ verify: headers, settle: headers, supported: headers }),
  });
}

export function createPayment(
  config: Pick<MerchantConfig, 'payTo' | 'facilitatorUrl' | 'facilitatorToken' | 'asset' | 'priceStroops'>,
): RequestHandler {
  const resourceServer = new x402ResourceServer(createFacilitatorClient(config)).register(NETWORK, new ExactStellarScheme());
  return paymentMiddleware(
    {
      [`GET ${PAID_PATH}`]: {
        accepts: {
          scheme: 'exact',
          network: NETWORK,
          payTo: config.payTo,
          price: { asset: config.asset ?? XLM_SAC, amount: String(config.priceStroops ?? PRICE_STROOPS) },
        },
        description: 'One live report, paid at once',
        mimeType: 'application/json',
      },
    },
    resourceServer,
  );
}

function defaultTabDeps(config: MerchantConfig, gate: GateDeps): TabDeps {
  const facilitator = createFacilitatorClient(config);
  const rpc = createRpc(config.rpcUrl ?? DEFAULT_RPC_URL, 10_000);
  const ledger = new StellarRpc.Server(config.rpcUrl ?? DEFAULT_RPC_URL);
  return {
    ...gate,
    facilitator,
    balance: (account) => readBalance(config.asset ?? XLM_SAC, account, config.rpcUrl),
    latestLedger: () => rpc.latestLedger(),
    succeeded: async (hash) => (await ledger.getTransaction(hash)).status === 'SUCCESS',
  };
}

function defaultInspect(config: MerchantConfig): NonNullable<AppOverrides['inspect']> {
  const asset = config.asset ?? XLM_SAC;
  return async (account) => {
    const verdict = await inspectAccount(account, {
      asset,
      timeoutMs: 10_000,
      ceilingStroops: config.ceilingStroops ?? DEFAULT_CEILING_STROOPS,
      ...(config.rpcUrl === undefined ? {} : { rpcUrl: config.rpcUrl }),
    });
    const balance = verdict.evidence.wasmHash === null ? null : await readBalance(asset, account, config.rpcUrl);
    return { verdict, balance };
  };
}

function requestLogger(log: (line: string) => void, decisions: Decision[]): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const path = req.path;
    res.on('finish', () => {
      const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
      const reason = text(res.locals.reason);
      const payer = text(res.locals.payer);
      const verdict: Verdict | undefined = res.locals.verdict;
      // a pass that x402 then refused (facilitator rejected or failed): keep the verdict evidence
      const evidence = verdict?.ok === true && res.statusCode !== 200 ? ` evidence=${JSON.stringify(verdict.evidence)}` : '';
      log(`${req.method} ${path} ${res.statusCode} reason=${reason ?? '-'} payer=${payer ?? '-'}${evidence}`);
      if (path === PAID_PATH || path === TAB_PATH) {
        decisions.unshift({
          time: new Date().toISOString(), path, status: res.statusCode, reason, payer, detail: text(res.locals.detail),
        });
        decisions.length = Math.min(decisions.length, LOG_LENGTH);
      }
    });
    next();
  };
}

/** Browsers name the page a request came from; refuse one from another site. Agents send no Origin. */
const sameOrigin: RequestHandler = (req, res, next) => {
  const origin = req.get('origin');
  if (origin !== undefined && new URL(origin).host !== req.get('host')) {
    res.status(403).json({ error: 'cross-site request' });
    return;
  }
  next();
};

export interface Shop {
  app: Express;
  tabs: TabBook;
  /** Collect tabs about to expire and keep following enrolled buyers. Call it now and then. */
  maintain(): Promise<void>;
}

export function createShop(config: MerchantConfig, overrides: AppOverrides = {}): Shop {
  const log = overrides.log ?? console.log;
  const asset = config.asset ?? XLM_SAC;
  const history = new HistoryBook(
    overrides.historySource ?? createHistorySource(config.rpcUrl), asset, config.historyFile,
  );
  const gateDeps = overrides.gateDeps ?? defaultGateDeps(config, history);
  const payment = overrides.payment ?? createPayment(config);
  const price = BigInt(config.priceStroops ?? PRICE_STROOPS);
  const limit = config.tabLimitStroops ?? DEFAULT_TAB_LIMIT_STROOPS;
  const tabs = new TabBook(
    {
      payTo: config.payTo,
      asset,
      priceStroops: price,
      limitStroops: limit,
      lifetimeSeconds: config.tabLifetimeSeconds ?? DEFAULT_TAB_LIFETIME_SECONDS,
    },
    { ...defaultTabDeps(config, gateDeps), ...overrides.tabDeps },
    config.tabFile,
  );
  const inspect = overrides.inspect ?? defaultInspect(config);
  const rpc = createRpc(config.rpcUrl ?? DEFAULT_RPC_URL, 10_000);
  const report = overrides.report ?? liveReport;
  const decisions: Decision[] = [];

  const app = express();
  app.use(requestLogger(log, decisions));
  app.use(express.static(PAGES));
  app.use('/ui', express.static(SHARED_UI));

  app.get('/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.get(PAID_PATH, createGate(gateDeps), payment, async (_req: Request, res: Response) => {
    const verdict: Verdict | undefined = res.locals.verdict;
    res.json({ resource: await report(), evidence: verdict === undefined ? null : verdict.evidence });
  });

  // The post-paid resource: each call adds one item to the caller's tab.
  app.get(TAB_PATH, async (req: Request, res: Response) => {
    const header = req.get(PAYMENT_HEADER) || req.get(LEGACY_PAYMENT_HEADER);
    const hint = typeof req.query.account === 'string' ? req.query.account : undefined;
    const quote = (account: string | undefined) => {
      const required = { x402Version: 2, resource: { url: TAB_PATH }, accepts: [tabs.requirements(account)] };
      res.set('PAYMENT-REQUIRED', encodePaymentRequiredHeader(required));
      return { ...required, tab: (account === undefined ? undefined : tabs.current(account)) ?? null };
    };
    if (header === undefined || header === '') {
      res.status(402).json(quote(hint));
      return;
    }
    // Fetched first: nobody should owe for a report that could not be made.
    const resource = await report();
    const result = await tabs.charge(header);
    if (!result.ok) {
      res.locals.reason = result.reason;
      res.locals.detail = result.detail;
      res.locals.payer = result.account ?? hint;
      res.status(result.status).json({ error: result.reason, reason: result.reason, detail: result.detail });
      return;
    }
    res.locals.payer = result.tab.account;
    // A full tab is collected before anything more is lent.
    const tab = tabs.isFull(result.tab) ? (await tabs.collect(result.tab.account)) ?? result.tab : result.tab;
    res.json({ resource, tab });
  });

  app.get('/api/shop', (_req: Request, res: Response) => {
    res.json({
      network: NETWORK,
      asset,
      assetLabel: config.assetLabel ?? (asset === XLM_SAC ? 'XLM' : 'test asset'),
      payTo: config.payTo,
      priceStroops: price.toString(),
      tabLimitStroops: limit.toString(),
      ceilingStroops: (config.ceilingStroops ?? DEFAULT_CEILING_STROOPS).toString(),
    });
  });

  app.get('/api/check', async (req: Request, res: Response) => {
    const account = typeof req.query.account === 'string' ? req.query.account : '';
    if (!StrKey.isValidContract(account)) {
      res.status(400).json({ error: 'give a smart-account contract address (C…)' });
      return;
    }
    try {
      const { verdict, balance } = await inspect(account);
      let judged = verdict;
      if (verdict.ok) {
        const followed = await history.check(account, verdict.evidence.ledger);
        if (!followed.ok) judged = refuseHistory(verdict.evidence, followed.detail);
      }
      res.json({ verdict: judged, balance: balance === null ? null : balance.toString(), enrolled: history.knows(account) });
    } catch (err) {
      if (!(err instanceof VerifierUnavailableError)) throw err;
      res.status(503).json({ error: `the chain could not be read: ${err.message}` });
    }
  });

  app.get('/api/activity', (_req: Request, res: Response) => {
    res.json({ tabs: tabs.list(), decisions });
  });

  app.post('/api/enroll', sameOrigin, express.json(), async (req: Request, res: Response) => {
    const { account, createdBy } = (req.body ?? {}) as { account?: unknown; createdBy?: unknown };
    if (typeof account !== 'string' || !StrKey.isValidContract(account) || typeof createdBy !== 'string') {
      res.status(400).json({ error: 'give the account and the hash of the transaction that created it' });
      return;
    }
    try {
      const result = await history.enroll(account, createdBy);
      res.status(result.ok ? 200 : 403).json(result.ok ? { enrolled: true } : { error: result.detail });
    } catch (err) {
      if (!(err instanceof VerifierUnavailableError)) throw err;
      res.status(503).json({ error: `the history could not be read: ${err.message}` });
    }
  });

  app.post('/api/collect', sameOrigin, express.json(), async (req: Request, res: Response) => {
    const account = (req.body as { account?: unknown } | undefined)?.account;
    if (typeof account !== 'string') {
      res.status(400).json({ error: 'give the account whose tab to collect' });
      return;
    }
    const tab = await tabs.collect(account);
    if (tab === undefined) {
      res.status(404).json({ error: 'that account has no open tab' });
      return;
    }
    res.status(tab.status === 'collected' ? 200 : 402).json({ tab });
  });

  const maintain = async (): Promise<void> => {
    await tabs.collectExpiring();
    await history.refreshAll(await rpc.latestLedger());
  };

  return { app, tabs, maintain };
}

export function createApp(config: MerchantConfig, overrides: AppOverrides = {}): Express {
  return createShop(config, overrides).app;
}
