import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = fileURLToPath(new URL('../../../demo-output/preview/', import.meta.url));
const { outputFiles, metafile } = await build({ absWorkingDir: here, entryPoints: ['../browser/page.ts'], write: false,
  platform: 'browser', format: 'iife', target: 'es2022', bundle: true, splitting: false,
  legalComments: 'eof', minify: true, charset: 'ascii', sourcemap: false, metafile: true });
if (outputFiles.length !== 1 || Object.values(metafile.outputs).some((v) => v.imports.length)) {
  throw new Error('Preview requires exactly one browser file and zero imports');
}
const js = outputFiles[0].text.replace(/\r\n?/g, '\n');
if (/<\/script\b/i.test(js)) throw new Error('Unexpected script delimiter');
const scriptHash = createHash('sha256').update(js).digest('base64');
const html = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>Policy-Proof KYA | Offline proposal review</title><link rel="icon" href="data:,"><main><h1>Review a Testnet proposal</h1>' +
  '<p>Offline review only. No passkey, account, receipt or payment will be created.</p>' +
  '<label>Fingerprint from the separate trusted chat <input id="digest" maxlength="64" autocomplete="off" disabled></label>' +
  '<label>Public proposal <input type="file" accept=".json,application/json" id="proposal" disabled></label>' +
  '<pre id="details"></pre><p><output aria-live="polite" id="status">Blocked: exact top-level preview required.</output></p>' +
  '<button id="review" disabled>Acknowledge details</button> <button id="cancel" disabled>Cancel</button> ' +
  '<button disabled>Native setup unavailable</button> <button disabled>Export public receipt unavailable</button></main>' +
  '<script>' + js + '</script></html>';
const serve = await readFile(join(here, 'serve.mjs'), 'utf8');
const entry = '\ntry { await serveOnce(' + JSON.stringify(html) + ',' + JSON.stringify(scriptHash) +
  ', (url) => console.log(url)); } catch (e) { console.error(e.message); process.exitCode = 1; }\n';
await mkdir(out, { recursive: true });
await writeFile(join(out, 'review.html'), html);
await writeFile(join(out, 'launch.mjs'), serve + entry);
for (const [name, body] of [['review.html', html], ['launch.mjs', serve + entry]]) {
  console.log(createHash('sha256').update(body).digest('hex') + '  ' + name);
}
