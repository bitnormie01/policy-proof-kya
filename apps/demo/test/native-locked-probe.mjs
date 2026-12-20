// Test-only document, no listening socket, output file, release switch, native helper or credentials.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { StrKey } from '@stellar/stellar-sdk';
const dir = fileURLToPath(new URL('../browser/', import.meta.url));
const options = { absWorkingDir:dir, stdin:{contents:`
  import { mountNativeSetup } from './native-setup.ts';
  document.getElementById('mount').addEventListener('click',async () => {
    const bytes = new TextEncoder().encode(document.getElementById('bytes').value);
    await mountNativeSetup(document.getElementById('panel'),bytes,document.getElementById('fingerprint').value);
    document.getElementById('mounted').textContent = 'checked';
  });`,resolveDir:dir,sourcefile:'nonshipping-probe.ts',loader:'ts'},
  write:false,bundle:true,platform:'browser',format:'iife',target:'es2022',splitting:false,charset:'ascii',
  minify:true,metafile:true,sourcemap:false,legalComments:'eof' };
const a = await build(options), b = await build(options);
assert.equal(a.outputFiles.length,1);
assert.deepEqual(Object.values(a.metafile.outputs)[0].imports,[]);
const js = a.outputFiles[0].text;
assert.equal(js,b.outputFiles[0].text); assert.doesNotMatch(js,/<\/script\b/i);
assert.ok(Object.keys(a.metafile.inputs).some(n => /(?:^|\/)smart-account-kit\/dist\/kit\.js$/.test(n)));
const html = '<!doctype html><html lang="en"><meta charset="utf-8"><title>Offline native lock only</title>' +
  '<link rel="icon" href="data:,"><textarea id="bytes"></textarea><input id="fingerprint"><button id="mount">Inspect</button>' +
  '<p id="mounted"></p><main id="panel"></main><script>' + js + '</script></html>';
const hash = createHash('sha256').update(js).digest('base64');
// Public encoding fixtures only, not accounts under control, credentials, signatures or transaction evidence.
const addresses = [11,12,13].map(i => StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(i)));
if (process.stdout.isTTY) throw new Error('Internal test harness only');
process.stdout.write(JSON.stringify({html,hash,addresses}));
