// What the shop sells: the Testnet network's current fees, read when the item is bought.
const HORIZON_URL = 'https://horizon-testnet.stellar.org';

interface FeeStats {
  last_ledger: string;
  last_ledger_base_fee: string;
  ledger_capacity_usage: string;
  fee_charged: { p50: string; p95: string };
}

export async function liveReport(): Promise<unknown> {
  const res = await fetch(`${HORIZON_URL}/fee_stats`, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) return { item: 'network-fee-report', error: `Horizon answered HTTP ${res.status}` };
  const stats = (await res.json()) as FeeStats;
  return {
    item: 'network-fee-report',
    ledger: Number(stats.last_ledger),
    baseFeeStroops: Number(stats.last_ledger_base_fee),
    ledgerCapacityUsed: Number(stats.ledger_capacity_usage),
    feeChargedStroops: { median: Number(stats.fee_charged.p50), p95: Number(stats.fee_charged.p95) },
  };
}
