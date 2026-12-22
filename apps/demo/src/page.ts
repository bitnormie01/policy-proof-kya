// A one-page local UI for the only two things a person has to do: create a passkey and approve the cap.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Assertion } from './smart-account.js';

export interface Passkey { spki: Buffer; credentialId: Buffer }
export interface Line { text: string; href?: string; ok?: boolean }

interface State { phase: 'register' | 'working' | 'approve' | 'done'; challenge?: string; credentialId?: string; lines: Line[] }

export interface Page {
  url: string;
  log(line: Line): void;
  register(): Promise<Passkey>;
  approve(challenge: Buffer, credentialId: Buffer): Promise<Assertion>;
  finish(): void;
  close(): void;
}

const APPROVAL_WAIT_MS = 15 * 60 * 1000;
const BODY_LIMIT = 16 * 1024;

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let body = '';
  for await (const chunk of req) {
    body += String(chunk);
    if (body.length > BODY_LIMIT) throw new Error('body too large');
  }
  return JSON.parse(body) as Record<string, unknown>;
}

function field(body: Record<string, unknown>, name: string): Buffer {
  const value = body[name];
  if (typeof value !== 'string' || value === '') throw new Error(`missing ${name}`);
  return Buffer.from(value, 'base64url');
}

function openBrowser(url: string): void {
  if (process.env.NO_OPEN === '1') return;
  const [command, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(command as string, args as string[], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

export async function startPage(port: number): Promise<Page> {
  const html = readFileSync(new URL('./page.html', import.meta.url));
  const state: State = { phase: 'working', lines: [] };
  let waiting: ((body: Record<string, unknown>) => void) | undefined;
  let origin = '';

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
    } else if (req.method === 'GET' && req.url === '/state') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(state));
    } else if (req.method === 'POST' && req.url === `/${state.phase}` && req.headers.origin === origin && waiting) {
      const body = await readJson(req);
      const resolve = waiting;
      waiting = undefined;
      state.phase = 'working';
      resolve(body);
      res.writeHead(204).end();
    } else {
      res.writeHead(404).end();
    }
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(() => res.writeHead(400).end());
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, 'localhost', resolve);
  });
  const bound = server.address();
  // WebAuthn needs a domain name, so the page must be opened on localhost, not 127.0.0.1.
  origin = `http://localhost:${typeof bound === 'object' && bound ? bound.port : port}`;

  function ask(phase: 'register' | 'approve'): Promise<Record<string, unknown>> {
    state.phase = phase;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no passkey ${phase} within 15 minutes`)), APPROVAL_WAIT_MS);
      waiting = (body) => {
        clearTimeout(timer);
        resolve(body);
      };
    });
  }

  console.log(`\nOpen ${origin} to create the passkey and approve the agent's cap.\n`);
  openBrowser(origin);

  return {
    url: origin,
    log(line) {
      state.lines.push(line);
      console.log(line.href ? `${line.text}\n    ${line.href}` : line.text);
    },
    async register() {
      const body = await ask('register');
      return { spki: field(body, 'publicKey'), credentialId: field(body, 'credentialId') };
    },
    async approve(challenge, credentialId) {
      state.challenge = challenge.toString('base64url');
      state.credentialId = credentialId.toString('base64url');
      const body = await ask('approve');
      return {
        authenticatorData: field(body, 'authenticatorData'),
        clientDataJSON: field(body, 'clientDataJSON'),
        signature: field(body, 'signature'),
      };
    },
    finish() {
      state.phase = 'done';
    },
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
