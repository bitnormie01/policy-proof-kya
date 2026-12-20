import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
const here = fileURLToPath(new URL('.',import.meta.url));
const sha256 = value => createHash('sha256').update(value).digest('hex');
const noticeName = /^(?:LICEN[SC]E|NOTICE|COPYING)(?:$|[.-])/i;

// Hash actual installed publisher files for the linked code, not registry summaries.
// Package roots cannot attest nested/bundled-license coverage: this inventory never clears release.
async function noticeInventory(output) {
  const byPackage = new Map();
  for (const [source,meta] of Object.entries(output.inputs)) {
    if (meta.bytesInOutput <= 0) continue;
    const last = source.lastIndexOf('node_modules/');
    if (last < 0) continue;
    const base = last + 'node_modules/'.length;
    const chunks = source.slice(base).split('/');
    const name = chunks.slice(0,chunks[0].startsWith('@') ? 2 : 1).join('/');
    const packagePath = resolve(here,source.slice(0,base) + name);
    const found = byPackage.get(name);
    if (found) { assert.equal(found.packagePath,packagePath); continue; }
    const manifest = JSON.parse(await readFile(join(packagePath,'package.json'),'utf8'));
    assert.equal(manifest.name,name);
    assert.equal(typeof manifest.version,'string');
    const notices = [];
    for (const f of (await readdir(packagePath)).filter(n=>noticeName.test(n)).sort()) {
      const bytes = await readFile(join(packagePath,f));
      assert.ok(bytes.byteLength > 0);
      notices.push({ file:f,sha256:sha256(bytes) });
    }
    byPackage.set(name,{ packagePath,name,version:manifest.version,license:manifest.license ?? null,notices });
  }
  return [...byPackage.values()].sort((a,b)=>a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    .map(({name,version,license,notices})=>({name,version,license,notices}));
}

// Side-effect-free, cloud-only artifact review. No disk output or resolved URL at build time.
export async function buildLockedSetupReview() {
  const config = { absWorkingDir:here,entryPoints:['../browser/setup-preview.ts'],write:false,platform:'browser',
    format:'iife',bundle:true,splitting:false,target:'es2022',minify:true,charset:'ascii',sourcemap:false,
    metafile:true,legalComments:'eof' };
  const b = await build(config);
  assert.equal(b.outputFiles.length,1);
  const outputs = Object.values(b.metafile.outputs);
  assert.equal(outputs.length,1); assert.deepEqual(outputs[0].imports,[]);
  const notices = await noticeInventory(outputs[0]);
  for (const [name,version] of [['smart-account-kit','0.11.1'],['smart-account-kit-bindings','0.6.0'],
    ['@stellar/stellar-sdk','17.4.0'],['@simplewebauthn/browser','13.3.0']]) {
    assert.equal(notices.find(x=>x.name===name)?.version,version);
  }
  assert.ok(!notices.some(x=>x.name.includes('stellar-wallets-kit')));
  const js = b.outputFiles[0].text.replace(/\r\n?/g,'\n');
  assert.doesNotMatch(js,/<\/script\b/i);
  const script = createHash('sha256').update(js).digest('base64');
  const html = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Policy-Proof KYA | Locked setup review</title><link rel="icon" href="data:,"><main><h1>Review potential Testnet setup</h1>' +
    '<p>Locked review build. No native passkey, account, funding, rule installation or payment is available.</p>' +
    '<label>Public proposal <input type="file" accept=".json,application/json" id="proposal" disabled></label>' +
    '<label>Fingerprint from the separate trusted chat <input id="fingerprint" maxlength="64" autocomplete="off" spellcheck="false" disabled></label>' +
    '<button type="button" id="review" disabled>Inspect public proposal</button>' +
    '<p><output id="state" aria-live="polite">Exact top-level review required.</output></p><div id="panel"></div></main>' +
    '<script>' + js + '</script></html>';
  const serve = (await readFile(join(here,'serve.mjs'),'utf8')).replace(/\r\n?/g,'\n');
  const launch = serve + '\nawait serveNativeReviewOnce(' + JSON.stringify(html) + ',' + JSON.stringify(script) +
    ',(url)=>console.log(url));\n';
  return { html,launch,script,htmlSha256:sha256(html),launchSha256:sha256(launch),notices,release:'BLOCKED' };
}
