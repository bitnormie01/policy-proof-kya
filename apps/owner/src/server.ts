import { fileURLToPath } from 'node:url';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { BadRequest, type OwnerConsole, type OwnerAction } from './console.js';

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

function field(body: unknown, name: string): Buffer {
  const value = (body as Record<string, unknown> | undefined)?.[name];
  if (typeof value !== 'string' || value === '') throw new BadRequest(`missing ${name}`);
  return Buffer.from(value, 'base64url');
}

/**
 * The console is for the person at this computer. It answers only to its own localhost name, so a website
 * cannot reach it by pointing a domain here, and takes changes only from its own page.
 */
function localOnly(req: Request, res: Response, next: NextFunction): void {
  const host = req.get('host') ?? '';
  const origin = req.get('origin');
  const local = /^localhost(:\d+)?$/.test(host);
  if (!local || (req.method !== 'GET' && origin !== `http://${host}`)) {
    res.status(403).json({ error: 'open the console on localhost and use it from its own page' });
    return;
  }
  next();
}

export function createOwnerApp(owner: OwnerConsole): Express {
  const app = express();
  app.use(localOnly);
  app.use(express.static(here('../public')));
  app.use('/ui', express.static(here('../../../packages/ui')));
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/state', async (_req, res) => {
    res.json(await owner.state());
  });
  app.post('/api/register', async (req, res) => {
    const account = await owner.register(field(req.body, 'publicKey'), field(req.body, 'credentialId'));
    res.json({ account });
  });
  app.post('/api/actions', async (req, res) => {
    const { id, challenge } = await owner.prepare((req.body ?? {}) as OwnerAction);
    res.json({ id, challenge: challenge.toString('base64url') });
  });
  app.post('/api/actions/:id', async (req, res) => {
    res.json(await owner.approve(String(req.params.id), {
      authenticatorData: field(req.body, 'authenticatorData'),
      clientDataJSON: field(req.body, 'clientDataJSON'),
      signature: field(req.body, 'signature'),
    }));
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const message = err instanceof Error ? err.message : String(err);
    res.status(err instanceof BadRequest ? 400 : 502).json({ error: message.split('\n')[0] });
  });
  return app;
}
