import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimIds } from './sim-setup';
import type { SimContext } from './simulate.command';

/**
 * The simulation's checks (weekly and at each month end): the integrity page (every control account against its
 * sub-ledger: customers, suppliers, treasuries, stock…), the trial balance, stock value against the inventory
 * account, the outbox, cost per vehicle, and the slowest routes so far. Each run is appended to checks.jsonl and
 * summarised in the log; anything off is flagged with «!!».
 */
interface IntegrityRow {
  key: string;
  label: string | null;
  accountCode: string | null;
  ledgerMinorUnits: string;
  subledgerMinorUnits: string;
  differenceMinorUnits: string;
  unexplained: { count: number };
}

const egp = (minor: string | number) => (Number(minor) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });

export async function runChecks(ctx: SimContext, ids: SimIds, label: string, asOf = '2026-11-30'): Promise<void> {
  const api = ctx.owner;
  const result: Record<string, unknown> = { label, asOf, at: new Date().toISOString() };
  const flags: string[] = [];
  const timed = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
    const started = Date.now();
    const value = await fn();
    (result.timings as Record<string, number>)[name] = Date.now() - started;
    return value;
  };
  result.timings = {};

  const outbox = await api.get<{ pending: number; processing: number; failed: number }>('/outbox-events/summary');
  result.outbox = outbox;
  if (outbox.failed) {
    flags.push(`outbox: ${outbox.failed} failed events`);
    const failed = await api.get<{ eventType?: string; type?: string; lastError?: string | null; error?: string | null }[]>('/outbox-events?status=failed');
    result.outboxFailed = failed.slice(0, 20);
  }

  const integrity = await timed('ledger-integrity', () => api.get<{ rows: IntegrityRow[]; documentTotalMismatches: unknown[] }>('/ledger-integrity'));
  result.integrity = integrity.rows.map((r) => ({ key: r.key, label: r.label, code: r.accountCode, ledger: r.ledgerMinorUnits, sub: r.subledgerMinorUnits, diff: r.differenceMinorUnits, unexplained: r.unexplained.count }));
  for (const r of integrity.rows) {
    if (r.differenceMinorUnits !== '0') flags.push(`integrity ${r.key}${r.label ? ` (${r.label})` : ''}: ledger ${egp(r.ledgerMinorUnits)} vs sub-ledger ${egp(r.subledgerMinorUnits)} → diff ${egp(r.differenceMinorUnits)}`);
    if (r.unexplained.count) flags.push(`integrity ${r.key}: ${r.unexplained.count} unexplained manual lines`);
  }
  if (integrity.documentTotalMismatches.length) flags.push(`${integrity.documentTotalMismatches.length} documents whose total differs from their lines`);

  const tb = await timed('trial-balance', () => api.get<{ totalDebit: { amountMinorUnits: string }; totalCredit: { amountMinorUnits: string }; rows: unknown[] }>(`/accounting-reports/trial-balance?asOfDate=${asOf}`));
  result.trialBalance = { debit: tb.totalDebit.amountMinorUnits, credit: tb.totalCredit.amountMinorUnits, rows: tb.rows.length };
  if (tb.totalDebit.amountMinorUnits !== tb.totalCredit.amountMinorUnits) flags.push(`trial balance off: Dr ${egp(tb.totalDebit.amountMinorUnits)} / Cr ${egp(tb.totalCredit.amountMinorUnits)}`);

  const valuation = await timed('valuation-summary', () => api.get<{ stockValue: string; inTransitValue: string; ledgerBalance: string | null; difference: string | null }>('/inventory-reports/valuation-summary'));
  // Transfers in transit by status (the summary's own in-transit figure compares dispatch timestamps — Postgres' real
  // clock — with the API's simulated «now», so in the simulation it misses them).
  const transit = await api.get<{ valueMinorUnits: string }[]>('/stock-transfers/in-transit-value');
  const inTransitNow = transit.reduce((sum, t) => sum + Number(t.valueMinorUnits), 0);
  result.stock = { ...valuation, inTransitByStatus: String(inTransitNow) };
  const unexplained = valuation.difference === null ? 0 : Number(valuation.difference) + Number(valuation.inTransitValue === '0' ? inTransitNow : 0);
  if (valuation.difference !== null && valuation.difference !== '0' && unexplained === 0) {
    ctx.log(`   stock vs ledger: difference ${egp(valuation.difference)} = goods in transit (${transit.length} warehouses) — explained`);
  } else if (valuation.difference !== null && valuation.difference !== '0') flags.push(`stock value ${egp(valuation.stockValue)} + in transit ${egp(valuation.inTransitValue)} vs inventory account ${egp(valuation.ledgerBalance ?? 0)} → diff ${egp(valuation.difference)}`);

  const month = asOf.slice(0, 7);
  try {
    const cost = await timed('fleet-cost-report', () => api.get<{ rows?: Record<string, unknown>[] }>(`/fleet-cost-report?from=${month}-01&to=${asOf}`));
    result.fleetCost = cost;
  } catch (err) {
    flags.push(`fleet cost report failed: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`);
  }

  // The screens people open all day, timed on the full data.
  const screens: [string, string][] = [
    ['invoice register', '/sales-invoices/register'],
    ['receipts', '/payments-received'],
    ['customers', '/customers'],
    ['stock levels HQ', `/stock/levels?warehouseId=${ids.warehouses.hq}`],
    ['treasuries', '/treasuries'],
    ['cash statement HQ', `/treasuries/${ids.treasuries.cash.hq}/statement`],
    ['income statement', `/accounting-reports/income-statement?fromDate=2026-10-01&toDate=${asOf}`],
    ['balance sheet', `/accounting-reports/balance-sheet?asOfDate=${asOf}`],
  ];
  for (const [name, path] of screens) {
    try {
      await timed(name, () => api.get(path));
    } catch (err) {
      (result.timings as Record<string, unknown>)[name] = `failed: ${err instanceof Error ? err.message.slice(0, 160) : String(err)}`;
    }
  }

  const slowest = [...ctx.stats.entries()]
    .map(([route, s]) => ({ route, count: s.count, avgMs: Math.round(s.totalMs / s.count), maxMs: s.maxMs }))
    .sort((a, b) => b.avgMs - a.avgMs)
    .slice(0, 12);
  result.slowestRoutes = slowest;
  result.flags = flags;

  writeFileSync(join(ctx.out, 'checks.jsonl'), `${JSON.stringify(result)}\n`, { flag: 'a' });
  ctx.log(`-- checks ${label}: TB Dr ${egp(tb.totalDebit.amountMinorUnits)} = Cr ${egp(tb.totalCredit.amountMinorUnits)}, stock ${egp(valuation.stockValue)} (diff ${valuation.difference === null ? '-' : egp(valuation.difference)}), outbox failed ${outbox.failed}`);
  for (const f of flags) ctx.log(`   !! ${f}`);
  ctx.log(`   timings: ${Object.entries(result.timings as Record<string, unknown>).map(([k, v]) => `${k} ${String(v)}ms`).join(', ')}`);
}
