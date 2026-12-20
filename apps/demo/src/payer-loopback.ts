import { request, Server, type IncomingMessage } from 'node:http';
import type { PayerPort } from './payer.js';

const ip = '127.0.0.1';
const route = '/paid';
const maxValueBytes = 8 * 1024;
const maxHeaderBytes = 12 * 1024;
const waitMs = 10000;

function refuse(): never { throw new Error('Owned merchant challenge read refused'); }

function endpoint(server: Server): { port: number; authority: string; url: string } {
  const a = server.address();
  if (!server.listening || a === null || typeof a === 'string' ||
      a.address !== ip || a.family !== 'IPv4' || !Number.isInteger(a.port) || a.port < 1 || a.port > 65535) refuse();
  const authority = ip + ':' + String(a.port);
  return { port: a.port, authority, url: 'http://' + authority + route };
}

function required(res: IncomingMessage): string {
  let found: string | undefined;
  for (let i = 0; i < res.rawHeaders.length; i += 2) {
    const name = res.rawHeaders[i]?.toLowerCase();
    if (name === 'payment-response') refuse();
    if (name !== 'payment-required') continue;
    const value = res.rawHeaders[i + 1];
    if (found !== undefined || value === undefined || value.length < 1 ||
        Buffer.byteLength(value, 'utf8') > maxValueBytes) refuse();
    found = value;
  }
  return found ?? refuse();
}

// Deliberately read-only. The returned function is only PayerPort.getChallenge.
// No option selects a different destination, credential, header, method, or path.
export function createOwnedChallengeReader(server: Server): PayerPort['getChallenge'] {
  if (!(server instanceof Server)) refuse();
  const bound = endpoint(server);
  let closed = false;
  server.once('close', () => { closed = true; });
  return async (url, signal) => {
    if (closed || signal.aborted || url !== bound.url || endpoint(server).url !== bound.url) return refuse();
    return new Promise((resolve, reject) => {
      const fail = (): void => { reject(new Error('Owned merchant challenge read refused')); };
      const req = request({
        protocol: 'http:', hostname: ip, port: bound.port, path: route, method: 'GET',
        agent: false, maxHeaderSize: maxHeaderBytes,
        headers: { host: bound.authority, accept: 'application/json', 'accept-encoding': 'identity' },
        signal: AbortSignal.any([signal, AbortSignal.timeout(waitMs)]),
      }, res => {
        res.once('error', fail);
        try {
          if (closed || signal.aborted || endpoint(server).url !== bound.url || res.statusCode !== 402 ||
              res.socket.remoteAddress !== ip || res.socket.remotePort !== bound.port ||
              res.socket.localAddress !== ip) return fail();
          resolve(Object.freeze({status: 402, url: bound.url, redirected: false, requiredHeader: required(res)}));
        } catch {
          fail();
        } finally {
          // The challenge has no body data the caller needs. Never buffer or parse any body.
          res.destroy();
        }
      });
      req.once('error', fail);
      req.end();
    });
  };
}
