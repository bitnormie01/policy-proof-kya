import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'vitest';
import { xdr } from '@stellar/stellar-sdk';
import { checkOfflineOperationCommitment } from '../src/setup-rpc-operation-commitment.js';

const sample: { resultXdr: string; resultMetaXdr: string } = JSON.parse(
  readFileSync(new URL('./fixtures/stellar-rpc-operation-commitment/get-transaction-v4.json', import.meta.url), 'utf8'),
);
const source = xdr.TransactionMeta.fromXdr(sample.resultMetaXdr, 'base64');
if (source.type !== 'v4' || !source.v4.sorobanMeta) throw Error('fixture must be v4');
const record = source.v4;
const soroban = source.v4.sorobanMeta;
const op = record.operations[0];
const result = xdr.TransactionResult.fromXdr(sample.resultXdr, 'base64');
const bad = /^Unusable Soroban operation commitment$/;
const meta = (patch: Partial<ConstructorParameters<typeof xdr.TransactionMetaV4>[0]>) =>
  xdr.TransactionMeta.v4(new xdr.TransactionMetaV4({ ...record, ...patch })).toXdr('base64');
const operation = (patch: Partial<ConstructorParameters<typeof xdr.OperationMetaV2>[0]>) =>
  new xdr.OperationMetaV2({ ...op, ...patch });
const reject = (r: unknown, m: unknown) =>
  assert.throws(() => checkOfflineOperationCommitment(r, m), { message: bad });

it('documented historical RPC example binds op events (not fees or diagnostics) and explicit SCV_VOID', () => {
  assert.equal(record.events.length, 2);
  assert.equal(record.diagnosticEvents.length, 22);
  const committed = checkOfflineOperationCommitment(sample.resultXdr, sample.resultMetaXdr);
  assert.deepEqual(committed, {
    kind: 'offline/operation-commitment-only',
    returnType: 'scvVoid',
    operationEventCount: 1,
  });
  assert(Object.isFrozen(committed));
  assert.deepEqual(Object.keys(sample).sort(), ['resultMetaXdr', 'resultXdr']);
});

it('rejects a different serializable return value', () => {
  reject(sample.resultXdr, meta({ sorobanMeta: new xdr.SorobanTransactionMetaV2({
    ...soroban, returnValue: xdr.ScVal.scvU32(7),
  }) }));
});

it('rejects removal, insertion, or replacement of a committed event', () => {
  for (const events of [[], [...op.events, op.events[0]], [new xdr.ContractEvent({
    ...op.events[0], contractId: null,
  })]]) reject(sample.resultXdr, meta({ operations: [operation({ events })] }));
});

it('diagnostics, fee events and ledger writes are explicitly outside this digest', () => {
  assert(op.changes.length > 0);
  const m = meta({ events: [], diagnosticEvents: [], operations: [operation({ changes: [] })] });
  const committed = checkOfflineOperationCommitment(sample.resultXdr, m);
  assert.deepEqual(committed, checkOfflineOperationCommitment(sample.resultXdr, sample.resultMetaXdr));
});

it('rejects missing Soroban metadata and absent (not SCV_VOID) return', () => {
  reject(sample.resultXdr, meta({ sorobanMeta: null }));
  reject(sample.resultXdr, meta({ sorobanMeta: new xdr.SorobanTransactionMetaV2({
    ...soroban, returnValue: null,
  }) }));
});

it('rejects no operation and ambiguous operation metadata', () => {
  reject(sample.resultXdr, meta({ operations: [] }));
  reject(sample.resultXdr, meta({ operations: [op, op] }));
});

it('rejects transaction failure, bad operation counts and a different commitment', () => {
  const wrap = (value: xdr.TransactionResultResult) =>
    new xdr.TransactionResult({ ...result, result: value }).toXdr('base64');
  assert.equal(result.result.type, 'txSuccess');
  const ops = result.result.results;
  const invoke = xdr.OperationResult.opInner(xdr.OperationResultTr.invokeHostFunction(
    xdr.InvokeHostFunctionResult.invokeHostFunctionSuccess(new Uint8Array(32)),
  ));
  for (const r of [xdr.TransactionResultResult.txBadAuth(),
    xdr.TransactionResultResult.txSuccess([]),
    xdr.TransactionResultResult.txSuccess([...ops, ...ops]),
    xdr.TransactionResultResult.txSuccess([invoke])]) {
    reject(wrap(r), sample.resultMetaXdr);
  }
});

it('rejects wrong result shape, unsupported meta and malformed/overbound XDR', () => {
  const unsupported = xdr.TransactionMeta.operations([]).toXdr('base64');
  reject(sample.resultXdr, unsupported);
  reject(null, sample.resultMetaXdr);
  reject(sample.resultXdr, {});
  reject(sample.resultXdr + '\n', sample.resultMetaXdr);
  reject(sample.resultXdr, sample.resultMetaXdr + 'AAAA');
  reject(sample.resultXdr, 'A'.repeat(65540));
  reject('A'.repeat(4100), sample.resultMetaXdr);
});
