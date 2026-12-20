// Private cloud fixture harness: public encodings only, no native entrypoint or network actions.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { StrKey } from '@stellar/stellar-sdk';
import { build } from 'esbuild';

const dir = fileURLToPath(new URL('../browser/',import.meta.url));
const bundle = await build({absWorkingDir:dir, stdin:{resolveDir:dir,loader:'ts',sourcefile:'receipt-download-fixture.ts',
  contents:`
    import { reviewBytes } from './review.ts';
    import { mountPublicSetupReceiptDownload } from './setup-receipt-download.ts';
    const byId = id => document.getElementById(id);
    let controller;
    byId('cancel').onclick = () => controller?.abort();
    byId('inspect').onclick = async () => {
      controller?.abort();
      controller = new AbortController();
      const box = byId('box');
      box.replaceChildren();
      try {
        const reviewed = await reviewBytes(new TextEncoder().encode(byId('proposal').value),byId('digest').value,Date.now);
        await mountPublicSetupReceiptDownload(box,reviewed,byId('receipt').value,controller.signal);
        byId('state').textContent = 'Ready';
      } catch {
        byId('state').textContent = 'Rejected';
      }
    };`
  },write:false,platform:'browser',format:'iife',bundle:true,splitting:false,minify:true,metafile:true,target:'es2022',
  charset:'ascii',sourcemap:false,legalComments:'eof'});
assert.equal(bundle.outputFiles.length,1);
assert.deepEqual(Object.values(bundle.metafile.outputs)[0].imports,[]);
const js = bundle.outputFiles[0].text;
assert.doesNotMatch(js,/<\/script\b/i);
assert.ok(!Object.keys(bundle.metafile.inputs).some(f=>f.includes('/smart-account-kit/')));
const hash = createHash('sha256').update(js).digest('base64');
const html = '<!doctype html><html lang="en"><meta charset="utf-8"><title>Inert public file download fixture</title>' +
  '<link rel="icon" href="data:,"><textarea id="proposal"></textarea><input id="digest"><textarea id="receipt"></textarea>' +
  '<button id="inspect">Inspect bytes</button><button id="cancel">Cancel fixture</button><div id="box"></div>' +
  '<output id="state"></output><script>' + js + '</script></html>';
const serve = await readFile(new URL('../preview/serve.mjs',import.meta.url),'utf8');
const launch = serve + '\nawait serveOnce(' + JSON.stringify(html) + ',' + JSON.stringify(hash) + ',url=>console.log(url));\n';
const bytes = i=>new Uint8Array(32).fill(i);
const addresses = [51,52,53].map(i=>StrKey.encodeEd25519PublicKey(bytes(i)));
const contracts = [54,55].map(i=>StrKey.encodeContract(bytes(i)));
if (process.stdout.isTTY) throw new Error('Internal offline test only');
process.stdout.write(JSON.stringify({launch,addresses,contracts}));
