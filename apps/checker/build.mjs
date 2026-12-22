// Builds the account checker into apps/checker/dist: three static files that any web host can serve.
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
mkdirSync(here('dist'), { recursive: true });
await build({
  entryPoints: [here('src/main.ts')],
  outfile: here('dist/checker.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  // The verifier and the SDK expect Node's Buffer.
  inject: [here('buffer-shim.js')],
  logLevel: 'info',
});
copyFileSync(here('index.html'), here('dist/index.html'));
copyFileSync(here('../../packages/ui/app.css'), here('dist/app.css'));
// Stops GitHub Pages running the files through Jekyll.
writeFileSync(here('dist/.nojekyll'), '');
