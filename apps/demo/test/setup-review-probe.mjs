import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { StrKey } from '@stellar/stellar-sdk';
import { buildLockedSetupReview } from '../preview/setup-review.mjs';
const a=await buildLockedSetupReview(), b=await buildLockedSetupReview();
assert.deepEqual(a,b);
assert.equal(a.release,'BLOCKED');
const recorded = JSON.parse(await readFile(new URL('../preview/setup-review-notices.json',import.meta.url),'utf8'));
assert.deepEqual(a.notices,recorded);
// Ephemeral public encoding fixtures only. Never register or contact accounts.
const addresses = [21,22,23].map(i=>StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(i)));
if (process.stdout.isTTY) throw new Error('Internal offline test only');
process.stdout.write(JSON.stringify({ ...a,addresses }));
