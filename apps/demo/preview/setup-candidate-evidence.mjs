import { createHash } from 'node:crypto';

const schema = 'policy-proof-kya-setup-only-byte-evidence-v1';
const label = 'BLOCKED_PRIVATE_REVIEW_ONLY_NO_DEVICE_OR_DELIVERY_AUTHORIZATION';
const launcherPath = 'policy-proof-kya-testnet-setup.mjs';
const noticeRoot = 'THIRD-PARTY-NOTICES/';
const maxFile = 8 * 1024 * 1024;
const maxInventory = 32 * 1024 * 1024;

function need(condition) {
  if (!condition) throw new Error('Inconsistent private Testnet setup byte evidence');
}
function exact(value, fields) {
  need(value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field)));
}
function digest(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function textDigest(value) { return digest(Buffer.from(JSON.stringify(value), 'utf8')); }
function bounded(bytes) {
  need(bytes instanceof Uint8Array && bytes.byteLength > 0 && bytes.byteLength <= maxFile);
  return bytes;
}
function pathIsSafe(path) {
  return typeof path === 'string' && path.length > 0 && path.length <= 240 &&
    path.split('/').every(part => /^[@A-Za-z0-9_-][@A-Za-z0-9._-]*$/.test(part) &&
      !part.endsWith('.') && !/^(?:AUX|CON|NUL|PRN|COM[0-9]|LPT[0-9])(?:\.|$)/i.test(part));
}
function measureFiles(files) {
  need(Array.isArray(files) && files.length > 0 && files.length <= 1024);
  const seen = new Set();
  let size = 0;
  const rows = files.map(file => {
    exact(file, ['path', 'bytes']);
    need(pathIsSafe(file.path));
    const folded = file.path.toLowerCase();
    need(!seen.has(folded));
    seen.add(folded);
    const bytes = bounded(file.bytes);
    size += bytes.byteLength;
    need(size <= maxInventory);
    return { path: file.path, byteLength: bytes.byteLength, sha256: digest(bytes) };
  });
  // Refuse file/directory collisions and differently cased directory aliases on Windows.
  const directories = new Map();
  for (const {path} of rows) {
    const parts = path.split('/');
    for (let n = 1; n < parts.length; n++) {
      const spelling = parts.slice(0, n).join('/'), folded = spelling.toLowerCase();
      need(!seen.has(folded) && (!directories.has(folded) || directories.get(folded) === spelling));
      directories.set(folded, spelling);
    }
  }
  return rows.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}
function measureBuild(value) {
  exact(value, ['launcher', 'html', 'script', 'notices']);
  const launcher = bounded(value.launcher), html = bounded(value.html), script = bounded(value.script);
  const notices = measureFiles(value.notices);
  const metadata = ['NOTICE.md', 'manifest.json', 'SHA256SUMS'].map(path => noticeRoot + path);
  need(metadata.every(path => notices.some(row => row.path === path)));
  const originals = notices.filter(row => row.path.startsWith(noticeRoot + 'originals/'));
  need(originals.length > 0 && notices.every(({path}) => metadata.includes(path) ||
    (path.startsWith(noticeRoot + 'originals/') &&
      /\/(?:Policy-Proof-KYA\.LICENSE|(?:LICEN[SC]E|COPYING|NOTICE)(?:-[0-9]+(?:\.[0-9]+)*)?(?:\.(?:txt|md))?)$/i.test(path)) ||
    (path.startsWith(noticeRoot + 'source-notices/') && /\.txt$/i.test(path))));
  return {
    launcher: { path: launcherPath, byteLength: launcher.byteLength, sha256: digest(launcher) },
    embeddedHtml: { byteLength: html.byteLength, sha256: digest(html) },
    embeddedScript: { byteLength: script.byteLength, sha256: digest(script),
      cspSha256Base64: createHash('sha256').update(script).digest('base64') },
    noticeMembers: notices,
  };
}

// Computes offline byte evidence, not a runtime guard, launch authorization, source
// provenance, proof of embedding, valid NOTICE inventory, or proof of independent builds.
// A reviewer still checks the actual closure/runtime and rehashes real archive members.
// Inputs are pre-extracted bytes supplied by review tooling. Never pass credentials or proposals.
export function measureSetupCandidateEvidence(input) {
  exact(input, ['canonicalCommit', 'tools', 'sourceFiles', 'sourceRoles', 'first', 'second']);
  need(typeof input.canonicalCommit === 'string' && /^[a-f0-9]{40}$/.test(input.canonicalCommit));
  exact(input.tools, ['node', 'pnpm', 'esbuild']);
  need(input.tools.node === 'v24.24.0' && input.tools.pnpm === '10.28.0' && input.tools.esbuild === '0.28.2');
  const source = measureFiles(input.sourceFiles);
  const roles = ['entry', 'owner', 'transport', 'builder', 'feeCopy', 'lockfile'];
  exact(input.sourceRoles, roles);
  const paths = roles.map(role => input.sourceRoles[role]);
  need(new Set(paths).size === roles.length && paths.every(path => source.some(row => row.path === path)));
  need(input.sourceRoles.lockfile === 'pnpm-lock.yaml' &&
    input.sourceRoles.feeCopy === 'apps/demo/browser/fee-address-handoff.ts' &&
    input.sourceRoles.entry !== 'apps/demo/browser/setup-preview.ts' &&
    input.sourceRoles.owner !== 'apps/demo/browser/native-setup.ts' &&
    input.sourceRoles.builder !== 'apps/demo/preview/setup-review.mjs');
  const first = measureBuild(input.first), second = measureBuild(input.second);
  need(JSON.stringify(first) === JSON.stringify(second));
  for (const field of ['launcher', 'html', 'script']) {
    need(Buffer.compare(input.first[field], input.second[field]) === 0);
  }
  const secondNotice = new Map(input.second.notices.map(({path, bytes}) => [path, bytes]));
  for (const {path, bytes} of input.first.notices) need(Buffer.compare(bytes, secondNotice.get(path)) === 0);
  const byteIdentities = {
    schema, state: label, scope: 'Testnet setup only; no payment, submission, or release',
    canonicalCommitClaim: input.canonicalCommit,
    toolchainClaim: {node: input.tools.node, pnpm: input.tools.pnpm, esbuild: input.tools.esbuild},
    sourceInventorySha256: textDigest(source),
    sourceRoles: Object.fromEntries(roles.map(role => [role, source.find(row => row.path === input.sourceRoles[role])])),
    outputs: first,
  };
  return { ...byteIdentities, evidenceSha256: textDigest(byteIdentities) };
}
