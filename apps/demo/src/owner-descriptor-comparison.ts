import { Address, xdr } from '@stellar/stellar-sdk';
import { WEBAUTHN_VERIFIER } from '@ppkya/verifier';

type Role = 'capped' | 'aboveCeiling';
type Pair = Readonly<{ capped:xdr.ScVal; aboveCeiling:xdr.ScVal }>;
const pointSize = 65;
const maxKeyBytes = 256; // stellar-accounts v0.8.0 MAX_EXTERNAL_KEY_SIZE
function refuse(): never { throw new Error('Owner descriptor comparison refused'); }

function descriptor(value: xdr.ScVal): Buffer {
  if (value.type !== 'scvVec' || value.vec?.length !== 3) return refuse();
  const [kind,verifier,data] = value.vec;
  if (kind.type !== 'scvSymbol' || kind.sym.toString() !== 'External' || verifier.type !== 'scvAddress' ||
      Address.fromScVal(verifier).toString() !== WEBAUTHN_VERIFIER || data.type !== 'scvBytes') return refuse();
  const bytes = data.bytes.toBytes();
  if (bytes.length <= pointSize || bytes.length > maxKeyBytes || bytes[0] !== 0x04) return refuse();
  return Buffer.from(bytes);
}

// Exact descriptor continuity only. The caller must separately establish native approval,
// official receipt and successful birth/admin effects; nothing here proves any of those.
export function createOwnerDescriptorComparison(birth:Pair, stop:AbortSignal) {
  let capped:Buffer | undefined;
  let above:Buffer | undefined;
  try {
    if (stop.aborted) return refuse();
    capped = descriptor(birth.capped);
    above = descriptor(birth.aboveCeiling);
    // v0.8.0 verifier's cryptographic identity is only the point. Full descriptors
    // remain required per-role; different suffixes must not imply different points.
    if (capped.subarray(0,pointSize).equals(above.subarray(0,pointSize)) ||
        capped.subarray(pointSize).equals(above.subarray(pointSize))) return refuse();
  } catch {
    capped?.fill(0); above?.fill(0); return refuse();
  }
  const symbols = {capped:Symbol(),aboveCeiling:Symbol()};
  function close() {
    capped?.fill(0); above?.fill(0); capped = undefined; above = undefined;
    stop.removeEventListener('abort',close);
  }
  function compare(role:Role, actual:xdr.ScVal):symbol {
    let observed:Buffer | undefined;
    try {
      if (stop.aborted || !capped || !above || (role !== 'capped' && role !== 'aboveCeiling')) return refuse();
      observed = descriptor(actual);
      if (!observed.equals(role === 'capped' ? capped : above)) return refuse();
      return symbols[role];
    } catch { return refuse(); }
    finally { observed?.fill(0); }
  }
  stop.addEventListener('abort',close,{once:true});
  return Object.freeze({kind:'offline/native-descriptor-comparison-only' as const,compare,close});
}
