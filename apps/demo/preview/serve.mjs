import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { Buffer } from 'node:buffer';

const HOST = 'localhost:49173';
const ORIGIN = 'http://' + HOST;
const exactHeader = (req, name, value, optional = false) => {
  const found = req.headersDistinct[name];
  return found === undefined ? optional : found.length === 1 && found[0] === value;
};

// Only tests inject a shorter deadline. The packaged entrypoint always uses 60 seconds.
// No file paths, user-supplied ports, request logs, CORS, browser launch or persistent state.
export async function serveOnce(html, scriptHash, announce, ttl = 60000) {
  return serveReviewedOnce(html, scriptHash, announce, ttl, "'none'");
}

// Cloud-only production-shaped review. No runtime option can enable a credential operation.
export async function serveNativeReviewOnce(html, scriptHash, announce) {
  return serveReviewedOnce(html, scriptHash, announce, 60000, 'https://soroban-testnet.stellar.org https://friendbot.stellar.org');
}

async function serveReviewedOnce(html, scriptHash, announce, ttl, connectSources) {
  const path = '/' + randomBytes(24).toString('hex');
  const page = Buffer.from(html, 'utf8');
  const csp = "default-src 'none'; script-src 'sha256-" + scriptHash +
    "'; connect-src " + connectSources +
    "; img-src data:; frame-ancestors 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; worker-src 'none'";
  const peers = new Set();
  let consumed = false;
  return await new Promise((resolve, reject) => {
    const server = createServer({ maxHeaderSize: 8192, requestTimeout: 4000, headersTimeout: 3000 }, (req, res) => {
      const ok = !consumed && req.method === 'GET' && req.url === path &&
        req.socket.localAddress === '127.0.0.1' && req.socket.remoteAddress === '127.0.0.1' &&
        exactHeader(req, 'host', HOST) && exactHeader(req, 'origin', ORIGIN, true) &&
        exactHeader(req, 'sec-fetch-mode', 'navigate', true) && exactHeader(req, 'sec-fetch-dest', 'document', true) &&
        req.headersDistinct['transfer-encoding'] === undefined && req.headersDistinct['content-length'] === undefined;
      if (!ok) {
        res.writeHead(404, { Connection: 'close', 'Content-Length': '0', 'Cache-Control': 'no-store' }); res.end(); return;
      }
      consumed = true;
      server.close();
      for (const other of peers) if (other !== req.socket) other.destroy();
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp,
        'Content-Length': page.length, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
        'X-Frame-Options': 'DENY', 'Cross-Origin-Opener-Policy': 'same-origin',
        'Permissions-Policy': 'publickey-credentials-get=(), publickey-credentials-create=()',
        'Cache-Control': 'no-store', Connection: 'close' });
      res.end(page);
    });
    server.maxConnections = 8;
    server.maxRequestsPerSocket = 1;
    server.on('connection', (s) => {
      peers.add(s); s.setTimeout(4000, () => s.destroy()); s.on('close', () => peers.delete(s));
    });
    server.on('upgrade', (_req, s) => s.destroy()); server.on('connect', (_req, s) => s.destroy());
    const timer = setTimeout(() => {
      consumed = true; server.close(); for (const s of peers) s.destroy();
      reject(new Error('Preview expired'));
    }, ttl);
    server.once('close', () => { clearTimeout(timer); resolve(); });
    server.once('error', () => {
      clearTimeout(timer); server.close(); for (const s of peers) s.destroy();
      reject(new Error('Preview port unavailable'));
    });
    server.listen({ host: '127.0.0.1', port: 49173, exclusive: true }, () => announce(ORIGIN + path));
  });
}
