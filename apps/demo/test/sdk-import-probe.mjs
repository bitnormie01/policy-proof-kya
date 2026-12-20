// Developer-only CI harness: no CLI output path, publish operation or remotely configurable profile.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { build } from 'esbuild';
const here = fileURLToPath(new URL('.', import.meta.url));
const settings = { absWorkingDir: here, entryPoints: ['../browser/sdk-inspect.ts'], write: false, bundle: true,
  platform: 'browser', format: 'iife', target: 'es2022', splitting: false, charset: 'ascii', minify: true,
  sourcemap: false, metafile: true, legalComments: 'eof' };
const a = await build(settings);
const b = await build(settings);
assert.equal(a.outputFiles.length, 1);
assert.equal(b.outputFiles.length, 1);
const js = a.outputFiles[0].text;
assert.equal(js, b.outputFiles[0].text);
assert.doesNotMatch(js, /<\/script\b/i);
const outs = Object.values(a.metafile.outputs);
assert.equal(outs.length, 1); assert.deepEqual(outs[0].imports, []);
const owners = new Map();
for (const [input, detail] of Object.entries(outs[0].inputs)) {
  if (detail.bytesInOutput === 0) continue;
  const end = input.lastIndexOf('node_modules/');
  if (end < 0) continue;
  const head = input.slice(0, end) + 'node_modules/';
  const parts = input.slice(end + 'node_modules/'.length).split('/');
  const name = parts.slice(0, parts[0].startsWith('@') ? 2 : 1).join('/');
  const root = resolve(here, head + name);
  if (owners.has(root)) continue;
  const meta = JSON.parse(await readFile(resolve(root,'package.json'), 'utf8'));
  const files = (await readdir(root)).filter(n => /^(?:LICEN[SC]E|NOTICE|COPYING)(?:$|[.-])/i.test(n)).sort();
  const notices = [];
  for (const n of files) {
    const bytes = await readFile(resolve(root,n));
    assert.ok(bytes.length > 0);
    notices.push([n,createHash('sha256').update(bytes).digest('hex')]);
  }
  assert.equal(meta.name, name);
  owners.set(root, { name, version: meta.version, license: meta.license, notices });
}
const rows = [...owners.values()].sort((x,y) => x.name.localeCompare(y.name));
for (const [name,version] of [['smart-account-kit','0.11.1'], ['smart-account-kit-bindings','0.6.0'],
                              ['@stellar/stellar-sdk','17.4.0']]) {
  assert.deepEqual(rows.filter(r => r.name === name).map(r => r.version), [version]);
}
assert.ok(!rows.some(r => r.name.includes('stellar-wallets-kit')));
const bindings = rows.find(r => r.name === 'smart-account-kit-bindings');
assert.equal(bindings.license, 'MIT'); assert.deepEqual(bindings.notices, []);
// Package-root inventory is NOT legal clearance: prebundled components and nested notices require full release review.
console.error(JSON.stringify({ release: 'BLOCKED', inputs: rows, bytes: a.outputFiles[0].contents.length,
  sha256: createHash('sha256').update(js).digest('hex') }));
const html = '<!doctype html><html lang="en"><meta charset="utf-8"><title>Offline SDK import check</title>' +
  '<link rel="icon" href="data:,"><button type="button" id="inspect" disabled>Inspect offline profile</button>' +
  '<output id="result">Not inspected. Native setup unavailable.</output><script>' + js + '</script></html>';
const hash = createHash('sha256').update(js).digest('base64');
// Only the cloud test driver's stdin pipe consumes these bytes. No live endpoint or output-path option.
if (process.stdout.isTTY) throw new Error('Internal test harness only');
process.stdout.write(JSON.stringify({ html, hash }));
