import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { request } from 'node:http';
import { connect } from 'node:net';
import test from 'node:test';
import { serveOnce } from '../preview/serve.mjs';

const body = '<!doctype html><title>local test</title>';
const hash = createHash('sha256').update('').digest('base64');
const host = 'localhost:49173';
function start(ttl = 3000) {
  const ready = Promise.withResolvers();
  const done = serveOnce(body, hash, ready.resolve, ttl);
  return { done, ready: Promise.race([ready.promise, done.then(() => { throw new Error('Never opened'); })]) };
}
async function get(path, method = 'GET', headers = {}) {
  return await new Promise((resolve, reject) => {
    const q = request({ host: '127.0.0.1', port: 49173, path, method, headers: { Host: host, ...headers }, agent: false }, r => {
      const chunks = []; r.on('data', c => chunks.push(c));
      r.on('end', () => resolve([r.statusCode, Buffer.concat(chunks).toString(), r.headers]));
    });
    q.on('error', reject); q.end();
  });
}
test('exact one page; wrong host, origin, path, method, fetch role and occupied port fail safely', async () => {
  const s = start(), url = new URL(await s.ready), path = url.pathname;
  assert.equal(url.origin, 'http://' + host);
  assert.match(path, /^\/[0-9a-f]{48}$/);
  await assert.rejects(serveOnce(body, hash, () => assert.fail(), 1000), /unavailable/);
  for (const args of [[path, 'GET', { Host: 'localhost' }], [path, 'GET', { Host: '127.0.0.1:49173' }],
    [path, 'GET', { Origin: 'https://example.invalid' }], ['/', 'GET'], [path + '?x', 'GET'], [path, 'HEAD'],
    [path, 'POST'], [path, 'GET', { 'Sec-Fetch-Dest': 'iframe' }]]) {
    const [code, text] = await get(...args); assert.equal(code, 404); assert.equal(text, '');
  }
  const [code, text, headers] = await get(path);
  assert.equal(code, 200); assert.equal(text, body);
  assert.ok(headers['content-security-policy'].includes("connect-src 'none'"));
  await s.done;
  await assert.rejects(get(path));
});
test('deadline closes listener and idle connection without ever serving it', async () => {
  const s = start(220);
  const rejected = assert.rejects(s.done, /expired/);
  const path = new URL(await s.ready).pathname;
  const peer = connect({ host: '127.0.0.1', port: 49173 });
  peer.on('error', () => undefined);
  const closed = new Promise(resolve => peer.once('close', resolve));
  await rejected; await closed;
  await assert.rejects(get(path));
});
