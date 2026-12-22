// A P-256 key that answers like a passkey, for tests and unattended runs. It also shows a limit of the
// whole idea: the chain cannot tell this apart from a passkey held in hardware by a person.
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import type { Assertion } from './smart-account.js';

const sha256 = (data: Uint8Array | string): Buffer => createHash('sha256').update(data).digest();
const USER_PRESENT_AND_VERIFIED = 0x05;

export interface SoftwarePasskey {
  /** The public key as SubjectPublicKeyInfo DER, which is what a browser hands back at registration. */
  spki: Buffer;
  credentialId: Buffer;
  assert(challenge: Uint8Array): Assertion;
}

export function softwarePasskey(): SoftwarePasskey {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return {
    spki: publicKey.export({ format: 'der', type: 'spki' }),
    credentialId: randomBytes(16),
    assert(challenge) {
      const authenticatorData = Buffer.concat([
        sha256('localhost'), Buffer.from([USER_PRESENT_AND_VERIFIED]), Buffer.alloc(4),
      ]);
      const clientDataJSON = Buffer.from(JSON.stringify({
        type: 'webauthn.get', challenge: Buffer.from(challenge).toString('base64url'), origin: 'http://localhost',
      }));
      const signature = sign('sha256', Buffer.concat([authenticatorData, sha256(clientDataJSON)]), privateKey);
      return { authenticatorData, clientDataJSON, signature };
    },
  };
}
