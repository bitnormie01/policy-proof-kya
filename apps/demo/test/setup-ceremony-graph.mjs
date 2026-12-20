import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// Compile the locked browser entry in memory. Do not execute the output.
const bundle = await build({
  absWorkingDir:fileURLToPath(new URL('../preview/',import.meta.url)),entryPoints:['../browser/setup-preview.ts'],
  write:false,format:'iife',platform:'browser',bundle:true,splitting:false,target:'es2022',
  minify:true,charset:'ascii',sourcemap:false,metafile:true,legalComments:'eof',
});
const {inputs,outputs} = bundle.metafile;
function uniqueEnd(suffix) {
  const paths = Object.keys(inputs).filter(s=>s.endsWith(suffix));
  assert.equal(paths.length,1,suffix);
  return paths[0];
}
const browser = uniqueEnd('/@simplewebauthn/browser/esm/index.js');
const abort = uniqueEnd('/@simplewebauthn/browser/esm/helpers/webAuthnAbortService.js');
const guard = uniqueEnd('/browser/setup-ceremony.ts');
const kit = uniqueEnd('/smart-account-kit/dist/kit.js');
const register = uniqueEnd('/@simplewebauthn/browser/esm/methods/startRegistration.js');
const auth = uniqueEnd('/@simplewebauthn/browser/esm/methods/startAuthentication.js');
for (const [from,to] of [[guard,browser],[kit,browser],[browser,abort],[register,abort],[auth,abort]]) {
  assert.ok(inputs[from].imports.some(x=>x.path === to),from);
}
const [page,...extra] = Object.values(outputs);
assert.deepEqual(extra,[]);
assert.deepEqual(page.imports,[]);
assert.ok([guard,abort,register,auth].every(k=>page.inputs[k].bytesInOutput > 0));
console.log('PASS: guard and Kit share exactly one pinned SimpleWebAuthn ESM entry and abort singleton');
