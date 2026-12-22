// The shop's memory of each enrolled buyer: how far its history has been followed and what was found.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { extendHistory, openHistory, type HistoryRecord, type HistoryResult, type HistorySource } from '@ppkya/verifier';

export const NOT_ENROLLED = 'This shop has not followed the account since it was created. Enrol it with the '
  + 'transaction that created it.';

/** How many buyers one shop follows. Each one costs a scan every time its history is brought up to date. */
const MAX_ACCOUNTS = 1000;

export class HistoryBook {
  private readonly records = new Map<string, HistoryRecord>();

  constructor(
    private readonly source: HistorySource,
    private readonly asset: string,
    private readonly file?: string,
  ) {
    if (file === undefined) return;
    try {
      for (const record of JSON.parse(readFileSync(file, 'utf8')) as HistoryRecord[]) {
        if (record.asset === asset) this.records.set(record.account, record);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  private keep(result: HistoryResult): HistoryResult {
    if (result.record === undefined) return result;
    const before = this.records.get(result.record.account);
    // A refused stranger is not worth remembering: asking again gives the same answer from the chain.
    if (before === undefined && !result.ok) return result;
    // Never go back: a slower check must not undo what a later one found.
    if (before !== undefined && before.checkedTo > result.record.checkedTo) return result;
    this.records.set(result.record.account, result.record);
    if (this.file !== undefined) {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify([...this.records.values()], null, 2));
    }
    return result;
  }

  knows(account: string): boolean {
    return this.records.has(account);
  }

  /** Start following an account. Anyone may ask: the answer comes from the chain, not from who asks. */
  async enroll(account: string, createdBy: string): Promise<HistoryResult> {
    const known = this.records.get(account);
    if (known !== undefined) return { ok: true, record: known };
    if (this.records.size >= MAX_ACCOUNTS) return { ok: false, detail: 'This shop is following as many accounts as it can.' };
    return this.keep(await openHistory(this.source, account, this.asset, createdBy));
  }

  async check(account: string, atLedger: number): Promise<HistoryResult> {
    const record = this.records.get(account);
    if (record === undefined) return { ok: false, detail: NOT_ENROLLED };
    return this.keep(await extendHistory(this.source, record, atLedger));
  }

  private refreshing = false;

  /** Follow every buyer up to now, so that no gap opens while one is away. */
  async refreshAll(latestLedger: number): Promise<void> {
    if (this.refreshing) return;
    this.refreshing = true;
    const failures: unknown[] = [];
    try {
      for (const account of [...this.records.keys()]) {
        await this.check(account, latestLedger).catch((err: unknown) => failures.push(err));
      }
    } finally {
      this.refreshing = false;
    }
    if (failures.length > 0) throw failures[0];
  }
}
