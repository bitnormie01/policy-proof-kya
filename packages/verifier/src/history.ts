// Reading an account's current rules is not enough. Code the account ran earlier could have stored a rule under
// an id nobody lists, and a token allowance granted while a loose rule existed outlives that rule. Both leave a
// trace only in the account's history, so this follows it from the transaction that created the account.
import {
  Address, Networks, StrKey, Transaction, TransactionBuilder, hash, rpc, scValToNative, xdr,
} from '@stellar/stellar-sdk';
import { ACCOUNT_WASM_HASH, DEFAULT_RPC_URL, DEFAULT_TIMEOUT_MS } from './constants';
import { VerifierUnavailableError } from './errors';
import { createRpc } from './rpc';

export const DEFAULT_HORIZON_URL = 'https://horizon-testnet.stellar.org';

export interface Creation { contractId: string; wasmHash: string; ledger: number }
export interface Scan { upgraded: boolean; spenders: string[]; scannedTo: number }

export interface HistorySource {
  /** The first ledger whose events can still be read. */
  oldestLedger(): Promise<number>;
  /** The contract that transaction created directly, or null when it created none. */
  creation(transactionHash: string): Promise<Creation | null>;
  /** Code changes of `account` and approvals it gave on `asset`, from `fromLedger` to at least `toLedger`. */
  scan(account: string, asset: string, fromLedger: number, toLedger: number): Promise<Scan>;
  allowance(asset: string, owner: string, spender: string): Promise<bigint>;
}

/** What has been established about one account, up to ledger `checkedTo`. */
export interface HistoryRecord {
  account: string;
  asset: string;
  createdBy: string;
  checkedTo: number;
  spenders: string[];
  upgraded: boolean;
}

export type HistoryResult =
  | { ok: true; record: HistoryRecord }
  | { ok: false; detail: string; record?: HistoryRecord };

const unproven = (detail: string, record?: HistoryRecord): HistoryResult =>
  (record === undefined ? { ok: false, detail } : { ok: false, detail, record });

/** Start following `account`, given the transaction that created it. */
export async function openHistory(
  source: HistorySource, account: string, asset: string, createdBy: string,
): Promise<HistoryResult> {
  const creation = await source.creation(createdBy);
  if (creation === null) return unproven('That transaction did not create a contract.');
  if (creation.contractId !== account) return unproven('That transaction created a different contract.');
  if (creation.wasmHash !== ACCOUNT_WASM_HASH) return unproven('The account was not created from the reviewed code.');
  const record = { account, asset, createdBy, checkedTo: creation.ledger - 1, spenders: [], upgraded: false };
  return extendHistory(source, record, creation.ledger);
}

/** Bring `record` up to `atLedger` and say whether anything in the history lets money out past the rules. */
export async function extendHistory(source: HistorySource, record: HistoryRecord, atLedger: number): Promise<HistoryResult> {
  let next = record;
  // Far behind what was already checked means a reset network, where the same address can hold anything.
  if (atLedger < record.checkedTo - 1000) return unproven('The network is behind what was checked before: it has been reset.');
  if (atLedger > record.checkedTo) {
    const from = record.checkedTo + 1;
    if (from < (await source.oldestLedger())) {
      return unproven('Part of the account’s history is older than the events that can still be read.');
    }
    const scan = await source.scan(record.account, record.asset, from, atLedger);
    if (scan.scannedTo < atLedger) return unproven('The account’s history could not be read up to now.');
    next = {
      ...record,
      checkedTo: scan.scannedTo,
      spenders: [...new Set([...record.spenders, ...scan.spenders])],
      upgraded: record.upgraded || scan.upgraded,
    };
  }
  if (next.upgraded) {
    return unproven('The account’s code has been replaced since it was created, so it may hold rules that cannot be listed.', next);
  }
  for (const spender of next.spenders) {
    if ((await source.allowance(next.asset, next.account, spender)) > 0n) {
      return unproven(`${spender} still holds an allowance, which moves money without any of the account’s rules.`, next);
    }
  }
  return { ok: true, record: next };
}

/** The contract a transaction envelope creates with a top-level operation. */
export function createdContract(envelopeXdr: string): Omit<Creation, 'ledger'> | null {
  const parsed = TransactionBuilder.fromXDR(envelopeXdr, Networks.TESTNET);
  const tx = parsed instanceof Transaction ? parsed : parsed.innerTransaction;
  const [op] = tx.operations;
  if (tx.operations.length !== 1 || op?.type !== 'invokeHostFunction') return null;
  const { func } = op;
  const create = func.type === 'hostFunctionTypeCreateContract' ? func.createContract
    : func.type === 'hostFunctionTypeCreateContractV2' ? func.createContractV2 : null;
  if (create === null || create.executable.type !== 'contractExecutableWasm') return null;
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(new xdr.HashIdPreimageContractId({
    networkId: hash(Buffer.from(Networks.TESTNET)),
    contractIdPreimage: create.contractIdPreimage,
  }));
  return {
    contractId: StrKey.encodeContract(hash(preimage.toXdr())),
    wasmHash: Buffer.from(create.executable.wasmHash.value).toString('hex'),
  };
}

const PAGE = 1000;
/** Ledgers asked for at once: the RPC gives up on long ranges. */
const CHUNK = 2000;
const MAX_REQUESTS = 200;
/** Event cursors start with a position whose upper 32 bits are the ledger. */
const cursorLedger = (cursor: string): number => Number(BigInt(cursor.split('-')[0] ?? '0') >> 32n);

export function createHistorySource(rpcUrl = DEFAULT_RPC_URL, horizonUrl = DEFAULT_HORIZON_URL): HistorySource {
  const server = new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith('http://') });
  const reader = createRpc(rpcUrl, DEFAULT_TIMEOUT_MS);
  const wrap = async <T>(what: string, work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (err) {
      throw new VerifierUnavailableError(`${what} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  return {
    oldestLedger: () => wrap('getHealth', async () => (await server.getHealth()).oldestLedger),

    creation: (transactionHash) => wrap('reading the creation transaction', async () => {
      if (!/^[0-9a-f]{64}$/.test(transactionHash)) return null;
      const res = await fetch(`${horizonUrl}/transactions/${transactionHash}`, { signal: AbortSignal.timeout(10_000) });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`Horizon answered HTTP ${res.status}`);
      const body = (await res.json()) as { successful: boolean; ledger: number; envelope_xdr: string };
      const created = body.successful ? createdContract(body.envelope_xdr) : null;
      return created === null ? null : { ...created, ledger: body.ledger };
    }),

    scan: (account, asset, fromLedger, toLedger) => wrap('getEvents', async () => {
      const approve = xdr.ScVal.scvSymbol('approve').toXdr('base64');
      const filters: rpc.Api.EventFilter[] = [
        // The only system event is a change of the contract's code.
        { type: 'system', contractIds: [account] },
        { type: 'contract', contractIds: [asset], topics: [[approve, new Address(account).toScVal().toXdr('base64'), '**']] },
      ];
      let upgraded = false;
      let scannedTo = fromLedger - 1;
      let cursor: string | undefined;
      const spenders = new Set<string>();
      for (let request = 0; request < MAX_REQUESTS && scannedTo < toLedger; request++) {
        const res = await server.getEvents(cursor === undefined
          ? { startLedger: scannedTo + 1, endLedger: scannedTo + 1 + CHUNK, filters, limit: PAGE }
          : { cursor, filters, limit: PAGE });
        for (const event of res.events) {
          if (event.type === 'system') upgraded = true;
          else if (event.topic[2] !== undefined) spenders.add(String(scValToNative(event.topic[2])));
        }
        const reached = cursorLedger(res.cursor);
        if (res.events.length === PAGE) {
          // The page ended inside ledger `reached`, so only the ledgers before it are fully read.
          if (res.cursor === cursor) break;
          cursor = res.cursor;
          scannedTo = Math.max(scannedTo, reached - 1);
        } else {
          if (reached <= scannedTo) break;
          cursor = undefined;
          scannedTo = reached;
        }
      }
      return { upgraded, spenders: [...spenders], scannedTo };
    }),

    async allowance(asset, owner, spender) {
      const res = await reader.simulateRead(asset, 'allowance', [new Address(owner).toScVal(), new Address(spender).toScVal()]);
      if (!res.ok || typeof res.retval !== 'bigint') throw new VerifierUnavailableError('an allowance could not be read');
      return res.retval;
    },
  };
}
