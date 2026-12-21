import assert from 'node:assert/strict';
import { test } from 'node:test';
import { measureSetupCandidateEvidence } from '../preview/setup-candidate-evidence.mjs';

const bytes = s => Buffer.from(s);
const file = path => ({path, bytes: bytes('fixture ' + path)});
const build = () => ({
  launcher: bytes('synthetic launcher, not runnable'),
  html: bytes('synthetic html'),
  script: bytes('synthetic script'),
  notices: ['manifest.json', 'SHA256SUMS', 'NOTICE.md', 'originals/LICENSE.md'].map(path => file('THIRD-PARTY-NOTICES/' + path)),
});
const fixture = () => {
  const sourceRoles = {
    entry:'apps/demo/candidate/setup-only-entry.ts', owner:'apps/demo/candidate/setup-only-owner.ts',
    transport:'apps/demo/candidate/setup-only-transport.ts', builder:'apps/demo/candidate/build.mjs',
    feeCopy:'apps/demo/browser/fee-address-handoff.ts', lockfile:'pnpm-lock.yaml',
  };
  return {canonicalCommit:'af4879d427898887c95984f5740957dc33fb641f',
    tools:{node:'v24.24.0',pnpm:'10.28.0',esbuild:'0.28.2'}, sourceRoles,
    sourceFiles:Object.values(sourceRoles).map(file), first:build(), second:build()};
};
const refuse = input => assert.throws(() => measureSetupCandidateEvidence(input), /Inconsistent private Testnet setup/);

test('literal two-build identities are deterministic under inventory order, not a release', () => {
  const a = fixture(), b = fixture();
  b.sourceFiles.reverse();
  b.second.notices.reverse();
  const out = measureSetupCandidateEvidence(a);
  assert.deepEqual(out, measureSetupCandidateEvidence(b));
  assert.equal(out.state, 'BLOCKED_PRIVATE_REVIEW_ONLY_NO_DEVICE_OR_DELIVERY_AUTHORIZATION');
  assert.equal(out.outputs.launcher.path, 'policy-proof-kya-testnet-setup.mjs');
  assert.match(out.evidenceSha256, /^[0-9a-f]{64}$/);
  assert(!JSON.stringify(out).includes('synthetic launcher, not runnable'));
});

test('source-byte changes alter the recorded identity', () => {
  const a = fixture(), b = fixture();
  b.sourceFiles[0].bytes[0] ^= 1;
  assert.notEqual(measureSetupCandidateEvidence(a).evidenceSha256, measureSetupCandidateEvidence(b).evidenceSha256);
});

test('any mismatched launcher, HTML, script or NOTICE bytes refuse', () => {
  for (const k of ['launcher','html','script']) {
    const a = fixture(); a.second[k][0] ^= 1; refuse(a);
  }
  const a = fixture(); a.second.notices[0].bytes[0] ^= 1; refuse(a);
});

test('no claims of approval, launch or altered toolchain accepted', () => {
  refuse({...fixture(), approved:true});
  const a = fixture(); a.tools.esbuild = '1.0.0'; refuse(a);
  const b = fixture(); b.canonicalCommit = 'main'; refuse(b);
});

test('role files must be present and not a relabeled locked preview', () => {
  const a = fixture(); a.sourceFiles.pop(); refuse(a);
  const b = fixture(); b.sourceRoles.entry = 'apps/demo/browser/setup-preview.ts';
  b.sourceFiles.push(file(b.sourceRoles.entry)); refuse(b);
  const c = fixture(); c.sourceRoles.owner = c.sourceRoles.entry; refuse(c);
});

test('oversize and invalid byte-bearing files refuse', () => {
  const a = fixture(); a.first.launcher = Buffer.alloc(8*1024*1024 + 1); refuse(a);
  const b = fixture(); b.first.html = 'text'; refuse(b);
  const c = fixture(); c.sourceFiles[1].bytes = Buffer.alloc(0); refuse(c);
});

test('ZIP path traversal, Windows reserved names and case collisions refuse', () => {
  for (const path of ['../outside','nested/../../escape','C:/evil','notes\\evil','some/NUL.txt','some/path.','PNPM-LOCK.YAML','apps','APPS/Another.ts']) {
    const a = fixture(); a.sourceFiles.push(file(path)); refuse(a);
  }
});

test('notice inventory requires its metadata and rejects executable filenames', () => {
  const a = fixture(); a.first.notices.shift(); refuse(a);
  const b = fixture(); b.first.notices.push(file('evil.mjs')); refuse(b);
  const c = fixture(); c.first.notices.push(file('THIRD-PARTY-NOTICES/../evil')); refuse(c);
  const d = fixture(); d.first.notices.push(file('THIRD-PARTY-NOTICES/originals/LICENSE.mjs')); refuse(d);
});
