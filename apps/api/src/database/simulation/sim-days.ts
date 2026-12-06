import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildCatalog, mulberry32, type BranchKey, type SimProduct } from './sim-catalog';
import { SimApiError, type SimApiClient } from './sim-api-client';
import { SIM_PASSWORD, type SimIds } from './sim-setup';
import type { SimContext } from './simulate.command';
import { runChecks } from './sim-checks';

/**
 * The daily run of the Alomda simulation (owner's go-ahead 2026-12-02): every working day from `from` to `to`
 * (Fridays off) with the API's clock on that day, through the real API, at the volumes agreed in the hand-over note:
 * van loads and rep van sales with «collect now», evening van settlements, wholesale orders → delivery notes → truck
 * trips → invoices, receipts (cash / bank / cheques with bounces), purchases with lots, supplier payments, branch
 * transfers, expenses, fuel, maintenance, rent, and the month-end work (stocktake, commissions, payroll).
 *
 * Five accountants work in parallel (acc1-5), each rep sells logged in as himself, each driver drives his own trips.
 * A failure is logged with its day and the run goes on. Progress (`done` days and the run's memory: stock, open
 * documents, cheques, odometers) is saved in state.json after every day so the run can resume.
 */

type Doc = { id: string; party: string; open: number; date: string };
interface PendingDelivery {
  deliveryId: string;
  orderId: string;
  customerId: string;
  lines: { orderLineId: string; qty: number; price: number }[];
}
interface Runtime {
  /** warehouseId → variantId → pieces (the three branch warehouses; vans are read from the server). */
  stock: Record<string, Record<string, number>>;
  /** variantId → pieces sold since the start (sets the stock targets). */
  sold: Record<string, number>;
  soldDays: number;
  odo: number[];
  openSales: (Doc & { kind: 'retail' | 'wholesale' })[];
  openPurchases: Doc[];
  cheques: { id: string; due: string; status: 'in_hand' | 'bounced'; bouncedOn?: string }[];
  pendingDeliveries: PendingDelivery[];
  delivered: PendingDelivery[];
  repInvoices: { id: string; rep: number; date: string }[];
  seq: number;
  once: Record<string, string>;
  failures: Record<string, string[]>;
  timings: Record<string, number>;
}
export interface SimState {
  ids: SimIds;
  done: string[];
  sim?: Runtime;
}

const CUR = 'EGP';
const money = (minor: number) => ({ amountMinorUnits: String(Math.round(minor)), currency: CUR });
const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const weekday = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();
const ageDays = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
const monthOf = (day: string) => day.slice(0, 7);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function workingDays(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) if (weekday(d) !== 5) out.push(d);
  return out;
}

function seedOf(day: string): number {
  return Number(day.replace(/-/g, '')) * 7 + 13;
}

class Day {
  readonly rand: () => number;
  constructor(
    readonly day: string,
    readonly fails: string[],
  ) {
    this.rand = mulberry32(seedOf(day));
  }
  pick<T>(items: T[]): T {
    return items[Math.floor(this.rand() * items.length)]!;
  }
  int(min: number, max: number): number {
    return min + Math.floor(this.rand() * (max - min + 1));
  }
  chance(p: number): boolean {
    return this.rand() < p;
  }
}

/** Runs the tasks over `size` workers; a failed task is logged and the rest go on. */
async function pool<T>(items: T[], size: number, fn: (item: T, worker: number) => Promise<void>, onError: (item: T, err: unknown) => void): Promise<void> {
  let next = 0;
  const worker = async (w: number) => {
    while (next < items.length) {
      const item = items[next++]!;
      try {
        await fn(item, w);
      } catch (err) {
        onError(item, err);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, (_, w) => worker(w)));
}

function describe(err: unknown): string {
  if (err instanceof SimApiError) {
    let detail = '';
    try {
      const body = JSON.parse(err.body) as { params?: unknown; message?: unknown; devMessage?: unknown };
      detail = JSON.stringify(body.params ?? body.devMessage ?? body.message ?? '').slice(0, 400);
    } catch {
      detail = err.body.slice(0, 200);
    }
    return `${err.method} ${err.path.split('?')[0]} → ${err.status} ${err.code ?? ''} ${detail}`;
  }
  return err instanceof Error ? err.message.slice(0, 300) : String(err);
}

export async function runDays(ctx: SimContext, state: SimState, statePath: string, from: string, to: string): Promise<void> {
  const sim = new Simulation(ctx, state, statePath);
  await sim.init();
  const days = workingDays(from, to).filter((d) => !state.done.includes(d));
  ctx.log(`days: ${days.length} to run (${days[0] ?? '-'} → ${days[days.length - 1] ?? '-'})`);
  for (const day of days) {
    // A clean stop between two days (e.g. to restart the API with a fix): create <out>/STOP.
    if (existsSync(join(ctx.out, 'STOP'))) {
      ctx.log(`STOP file found: stopping before ${day} (resume later with the same command).`);
      return;
    }
    const started = Date.now();
    await sim.runDay(day);
    const secs = Math.round((Date.now() - started) / 1000);
    state.done.push(day);
    sim.rt.timings[day] = secs;
    sim.save();
    ctx.log(`== ${day} done in ${secs}s, ${sim.rt.failures[day]?.length ?? 0} failures`);
    const next = workingDays(addDays(day, 1), addDays(day, 7))[0];
    const monthEnd = !next || monthOf(next) !== monthOf(day);
    if (monthEnd || weekday(day) === 4) {
      try {
        await runChecks(ctx, state.ids, `${monthEnd ? 'month-end' : 'week'} ${day}`, day);
      } catch (err) {
        ctx.log(`checks ${day} failed: ${describe(err)}`);
      }
      snapshot(ctx, statePath, day);
    }
  }
}

/**
 * A weekly restore point: the tenant schema (pg_dump inside the local Postgres container) and state.json, so a run that
 * meets a data-damaging bug goes back a week, not to the start. Local only; skipped quietly without Docker.
 */
function snapshot(ctx: SimContext, statePath: string, day: string): void {
  const container = process.env.SIM_PG_CONTAINER ?? 'erp-platform-postgres-1';
  const dir = join(ctx.out, 'snapshots');
  try {
    mkdirSync(dir, { recursive: true });
    const inside = `/tmp/${ctx.schema}-${day}.dump`;
    execFileSync('docker', ['exec', container, 'pg_dump', '-U', 'erp', '-d', 'erp_platform', '-n', ctx.schema, '-Fc', '-f', inside], { stdio: 'ignore' });
    execFileSync('docker', ['cp', `${container}:${inside}`, join(dir, `${ctx.schema}-${day}.dump`)], { stdio: 'ignore' });
    execFileSync('docker', ['exec', container, 'rm', '-f', inside], { stdio: 'ignore' });
    copyFileSync(statePath, join(dir, `state-${day}.json`));
    ctx.log(`   snapshot ${day} saved`);
  } catch (err) {
    ctx.log(`   snapshot ${day} skipped: ${err instanceof Error ? err.message.slice(0, 160) : String(err)}`);
  }
}

class Simulation {
  readonly ids: SimIds;
  readonly cat = buildCatalog();
  rt!: Runtime;
  acc: SimApiClient[] = [];
  reps: SimApiClient[] = [];
  drivers: SimApiClient[] = [];
  /** Cumulative popularity, for picking items like a real order book. */
  private cum: number[] = [];
  private repItems: number[][] = [];
  private defaultLocation = new Map<string, string>();
  private day!: Day;

  constructor(
    readonly ctx: SimContext,
    readonly state: SimState,
    readonly statePath: string,
  ) {
    this.ids = state.ids;
  }

  async init(): Promise<void> {
    const { ids } = this;
    this.rt = this.state.sim ?? {
      stock: {},
      sold: {},
      soldDays: 0,
      odo: ids.vehicles.map((_, i) => 40_000 + i * 9_000),
      openSales: [],
      openPurchases: [],
      cheques: [],
      pendingDeliveries: [],
      delivered: [],
      repInvoices: [],
      seq: 0,
      once: {},
      failures: {},
      timings: {},
    };
    this.state.sim = this.rt;
    this.acc = ids.accountants.map((a, i) => this.ctx.client(`acc${i + 1}`, a.email, SIM_PASSWORD));
    this.reps = ids.reps.map((r, i) => this.ctx.client(`rep${i + 1}`, r.email, SIM_PASSWORD));
    this.drivers = ids.drivers.map((d, i) => this.ctx.client(`driver${i + 1}`, d.email, SIM_PASSWORD));
    let total = 0;
    this.cum = this.cat.products.map((p) => (total += p.popularity));
    // Each rep carries 70 items: the market's best sellers plus his own mix.
    const best = this.cat.products.map((p, i) => [p.popularity, i] as const).sort((a, b) => b[0] - a[0]).slice(0, 40).map(([, i]) => i);
    const r = mulberry32(777);
    this.repItems = ids.reps.map(() => {
      const set = new Set(best);
      while (set.size < 70) set.add(Math.floor(r() * this.cat.products.length));
      return [...set];
    });
    for (const w of await this.ctx.owner.get<{ id: string; defaultLocation?: { id: string } | null }[]>('/warehouses')) {
      if (w.defaultLocation?.id) this.defaultLocation.set(w.id, w.defaultLocation.id);
    }
  }

  save(): void {
    writeFileSync(this.statePath, JSON.stringify(this.state));
    writeFileSync(join(this.ctx.out, 'failures.json'), JSON.stringify(this.rt.failures, null, 1));
  }

  private fail(what: string, err: unknown): void {
    const line = `${what}: ${describe(err)}`;
    (this.rt.failures[this.day.day] ??= []).push(line);
    this.ctx.log(`  ! ${line}`);
  }

  private async step(label: string, fn: () => Promise<void>): Promise<void> {
    const started = Date.now();
    try {
      await fn();
    } catch (err) {
      this.fail(label, err);
    }
    this.ctx.log(`  ${label} (${Math.round((Date.now() - started) / 1000)}s)`);
  }

  private product(i: number): SimProduct & { variantId: string; productId: string } {
    return { ...this.cat.products[i]!, ...this.ids.products[i]! };
  }

  private pickProduct(): number {
    const x = this.day.rand() * this.cum[this.cum.length - 1]!;
    let lo = 0;
    let hi = this.cum.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.cum[mid]! < x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private have(warehouseId: string, variantId: string): number {
    return this.rt.stock[warehouseId]?.[variantId] ?? 0;
  }
  private move(warehouseId: string, variantId: string, pieces: number): void {
    const w = (this.rt.stock[warehouseId] ??= {});
    w[variantId] = (w[variantId] ?? 0) + pieces;
  }
  private sell(variantId: string, pieces: number): void {
    this.rt.sold[variantId] = (this.rt.sold[variantId] ?? 0) + pieces;
  }
  /** Pieces sold a day of this item so far (the stock targets follow it). */
  private dailyDemand(i: number): number {
    const p = this.product(i);
    const observed = this.rt.soldDays > 2 ? (this.rt.sold[p.variantId] ?? 0) / this.rt.soldDays : 0;
    return Math.max(observed, p.popularity * 220);
  }
  /** The vehicle's odometer after `km` more; it never goes back (trips and fill-ups of a vehicle interleave). */
  private drive(vi: number, km: number): number {
    this.rt.odo[vi] = Math.round(this.rt.odo[vi]! + km);
    return this.rt.odo[vi]!;
  }
  private nextSeq(): number {
    return ++this.rt.seq;
  }

  async waitOutbox(label: string, maxMs = 15 * 60_000): Promise<void> {
    const started = Date.now();
    for (;;) {
      const s = await this.ctx.owner.get<{ pending: number; processing: number; failed: number }>('/outbox-events/summary');
      if (s.pending + s.processing === 0) {
        const waited = Math.round((Date.now() - started) / 1000);
        if (waited >= 5) this.ctx.log(`  outbox (${label}): drained in ${waited}s`);
        if (s.failed) this.ctx.log(`  outbox (${label}): ${s.failed} FAILED`);
        return;
      }
      // Events that failed and wait for their next retry (back-off up to an hour) don't hold the day: log and go on.
      if (Date.now() - started > 45_000) {
        const pending = await this.ctx.owner.get<{ id: string; eventType: string; attempts: number; lastError: string | null; entityId: string }[]>('/outbox-events?status=pending');
        if (pending.length && pending.every((e) => e.attempts > 0) && s.processing === 0) {
          for (const e of pending) {
            const key = `outbox-retrying-${e.id}`;
            if (this.rt.once[key]) continue;
            this.rt.once[key] = this.day.day;
            this.fail(`outbox ${e.eventType} ${e.entityId} retrying`, new Error(e.lastError ?? 'no error text'));
          }
          return;
        }
      }
      if (Date.now() - started > maxMs) {
        this.ctx.log(`  outbox (${label}): still ${s.pending} pending / ${s.processing} processing after ${Math.round(maxMs / 60000)} min — going on`);
        return;
      }
      await sleep(1500);
    }
  }

  /** Reads the branch warehouses' stock from the server (after the outbox drained), so the run never drifts. */
  async refreshStock(): Promise<void> {
    for (const key of ['hq', 'giza', 'alex'] as BranchKey[]) {
      const warehouseId = this.ids.warehouses[key];
      const levels = await this.acc[0]!.get<{ productVariantId: string; locationId: string; quantityOnHand: number }[]>(`/stock/levels?warehouseId=${warehouseId}`);
      const loc = this.defaultLocation.get(warehouseId);
      const map: Record<string, number> = {};
      for (const l of levels) if (!loc || l.locationId === loc) map[l.productVariantId] = (map[l.productVariantId] ?? 0) + l.quantityOnHand;
      this.rt.stock[warehouseId] = map;
    }
  }

  async runDay(day: string): Promise<void> {
    this.day = new Day(day, (this.rt.failures[day] ??= []));
    await this.ctx.setClock(`${day}T08:00:00`);
    this.ctx.log(`== ${day} (${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][weekday(day)]})`);
    const first = !this.rt.once.opening;
    if (first) {
      await this.step('opening stock: a purchase from every supplier', () => this.openingPurchases());
      await this.waitOutbox('opening');
      await this.refreshStock();
      await this.step('opening branch transfers', () => this.branchTransfers(true));
      this.rt.once.opening = day;
    }
    await this.waitOutbox('morning');
    await this.refreshStock();

    // Morning: goods in, branches fed, vans loaded, wholesale orders picked and confirmed.
    await this.step('purchases', () => this.purchases());
    // Goods received land in stock through the outbox: load the vans only once they are in.
    await this.waitOutbox('after purchases');
    await this.refreshStock();
    if (!first && [6, 1, 3].includes(weekday(day))) await this.step('branch transfers', () => this.branchTransfers(false));
    await this.step('van loads', () => this.vanLoads());
    await this.step('wholesale orders + delivery notes', () => this.wholesaleOrders());
    if (weekday(day) === 6 || first) await this.step('custody top-ups', () => this.custodyTopUps());
    await this.step('rent', () => this.rent());
    await this.waitOutbox('after loading');

    // The day: reps sell, trucks deliver, the office collects and pays.
    await this.ctx.setClock(`${day}T11:00:00`);
    await Promise.all([
      this.step('rep van sales', () => this.repSales()),
      this.step('truck trips', () => this.trips()),
      this.step('office work', () => this.officeWork()),
    ]);
    await this.waitOutbox('after sales');

    // Evening: invoices for what was delivered, van settlements, cash to the bank, month end.
    await this.ctx.setClock(`${day}T18:00:00`);
    await this.step('invoices from delivered orders', () => this.invoiceDelivered());
    await this.step('sales returns', () => this.salesReturns());
    await this.step('van settlements', () => this.vanSettlements());
    await this.step('cash to the bank', () => this.depositCash());
    await this.step('one-off cases', () => this.oneOffs());
    const next = workingDays(addDays(day, 1), addDays(day, 7))[0];
    if (!next || monthOf(next) !== monthOf(day)) await this.step('month end', () => this.monthEnd());
    this.rt.soldDays += 1;
    await this.waitOutbox('end of day');
  }

  // ───────────────────────────────── purchases and stock ─────────────────────────────────

  private async purchaseInvoice(api: SimApiClient, supplierIndex: number, items: { i: number; cartons: number; expiry?: string }[], tag: string): Promise<void> {
    const { day } = this.day;
    const lines = items.map(({ i, cartons, expiry }) => {
      const p = this.product(i);
      const cartonPieces = p.perBox * p.boxesPerCarton;
      const exp = expiry ?? (() => {
        const d = new Date(`${day}T12:00:00Z`);
        d.setUTCMonth(d.getUTCMonth() + p.shelfMonths);
        return d.toISOString().slice(0, 10);
      })();
      return {
        productVariantId: p.variantId,
        unitOfMeasureId: this.ids.units.carton,
        quantityInvoiced: cartons,
        unitPrice: money(p.cost * cartonPieces),
        taxRuleIds: [],
        lots: [{ lotNumber: `L${day.replace(/-/g, '').slice(2)}${tag}-${p.code.slice(4)}`, expiryDate: exp, quantity: cartons }],
      };
    });
    const total = items.reduce((s, { i, cartons }) => {
      const p = this.product(i);
      return s + p.cost * p.perBox * p.boxesPerCarton * cartons;
    }, 0);
    const supplierId = this.ids.suppliers[supplierIndex]!;
    const invoice = await api.post<{ id: string }>('/purchase-invoices', {
      supplierId,
      directLines: lines,
      warehouseId: this.ids.warehouses.hq,
      supplierInvoiceNumber: `S${supplierIndex + 1}-${day.replace(/-/g, '')}${tag}-${this.nextSeq()}`,
      invoiceDate: day,
      notes: tag === 'P' ? 'دفعة عرض بتاريخ صلاحية قريب' : null,
    });
    await api.post(`/purchase-invoices/${invoice.id}/post`);
    for (const { i, cartons } of items) {
      const p = this.product(i);
      this.move(this.ids.warehouses.hq, p.variantId, cartons * p.perBox * p.boxesPerCarton);
    }
    this.rt.openPurchases.push({ id: invoice.id, party: supplierId, open: total, date: day });
  }

  private hqTarget(i: number): number {
    return this.dailyDemand(i) * 12;
  }

  private async openingPurchases(): Promise<void> {
    const bySupplier = new Map<number, { i: number; cartons: number }[]>();
    this.cat.products.forEach((p, i) => {
      const cartons = Math.max(3, Math.ceil(this.hqTarget(i) / (p.perBox * p.boxesPerCarton)));
      bySupplier.set(p.supplierIndex, [...(bySupplier.get(p.supplierIndex) ?? []), { i, cartons }]);
    });
    await pool([...bySupplier.entries()], 5, ([s, items], w) => this.purchaseInvoice(this.acc[w]!, s, items, 'O'), (e, err) => this.fail(`opening purchase supplier ${e[0] + 1}`, err));
  }

  private async purchases(): Promise<void> {
    const hq = this.ids.warehouses.hq;
    const bySupplier = new Map<number, { i: number; cartons: number }[]>();
    this.cat.products.forEach((p, i) => {
      const target = this.hqTarget(i);
      const have = this.have(hq, this.ids.products[i]!.variantId);
      if (have > target * 0.5) return;
      const cartons = Math.max(2, Math.ceil((target - have) / (p.perBox * p.boxesPerCarton)));
      bySupplier.set(p.supplierIndex, [...(bySupplier.get(p.supplierIndex) ?? []), { i, cartons }]);
    });
    // The buyer handles the 14 most urgent suppliers a day.
    const list = [...bySupplier.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 14);
    const tasks: { s: number; items: { i: number; cartons: number; expiry?: string }[]; tag: string }[] = list.map(([s, items]) => ({ s, items, tag: '' }));
    // November Mondays: a promo lot close to its expiry (the real DB date is 2026-12, so «near» = mid December).
    if (this.day.day >= '2026-11-01' && weekday(this.day.day) === 1) {
      const items = [0, 1, 2, 3].map(() => this.pickProduct());
      const s = this.cat.products[items[0]!]!.supplierIndex;
      const same = items.filter((i) => this.cat.products[i]!.supplierIndex === s);
      tasks.push({ s, items: same.map((i) => ({ i, cartons: 3, expiry: '2026-12-20' })), tag: 'P' });
    }
    await pool(tasks, 5, (t, w) => this.purchaseInvoice(this.acc[w]!, t.s, t.items, t.tag), (t, err) => this.fail(`purchase supplier ${t.s + 1}`, err));
    if (tasks.length) this.ctx.log(`    ${tasks.length} purchase invoices`);
  }

  private async branchTransfers(opening: boolean): Promise<void> {
    const hq = this.ids.warehouses.hq;
    const tasks: { branch: 'giza' | 'alex'; lines: { productVariantId: string; quantity: number }[] }[] = [];
    for (const branch of ['giza', 'alex'] as const) {
      const wh = this.ids.warehouses[branch];
      const lines: { productVariantId: string; quantity: number }[] = [];
      this.cat.products.forEach((p, i) => {
        const v = this.ids.products[i]!.variantId;
        // A branch carries ~10 days of its quarter of the sales (its three vans reload from it daily).
        const target = this.dailyDemand(i) * 0.25 * 10;
        const need = target - this.have(wh, v);
        if (!opening && need < target * 0.4) return;
        const cartonPieces = p.perBox * p.boxesPerCarton;
        const pieces = Math.max(1, Math.ceil(need / cartonPieces)) * cartonPieces;
        if (this.have(hq, v) - pieces < this.hqTarget(i) * 0.2) return;
        lines.push({ productVariantId: v, quantity: pieces });
      });
      if (lines.length) tasks.push({ branch, lines });
    }
    await pool(tasks, 2, async (t, w) => {
      const api = this.acc[w]!;
      const transfer = await api.post<{ id: string }>('/stock-transfers', {
        fromWarehouseId: hq,
        toWarehouseId: this.ids.warehouses[t.branch],
        transferDate: this.day.day,
        notes: 'تغذية الفرع',
        lines: t.lines,
      });
      await api.post(`/stock-transfers/${transfer.id}/post`);
      for (const l of t.lines) {
        this.move(hq, l.productVariantId, -l.quantity);
        this.move(this.ids.warehouses[t.branch], l.productVariantId, l.quantity);
      }
      this.ctx.log(`    transfer to ${t.branch}: ${t.lines.length} lines`);
    }, (t, err) => this.fail(`transfer to ${t.branch}`, err));
  }

  // ───────────────────────────────── vans ─────────────────────────────────

  private repBranch(r: number): BranchKey {
    return this.cat.reps[r]!.branch;
  }

  private async vanLoads(): Promise<void> {
    // A load left as a draft by a failure yesterday is cancelled (a real storekeeper would clear it too).
    for (const draft of await this.acc[0]!.get<{ id: string }[]>('/van-loads?status=draft')) {
      await this.acc[0]!.post(`/stock-transfers/${draft.id}/cancel`, {}).catch((e: unknown) => this.fail('cancel stale van load', e));
    }
    await pool(this.ids.reps.map((_, r) => r), 4, async (r, w) => {
      const rep = this.reps[r]!;
      const staff = this.acc[w]!;
      const van = await rep.get<{ productVariantId: string; quantityOnHand: number; damaged: boolean }[]>('/van-loads/my-van/stock');
      const onVan = new Map<string, number>();
      for (const l of van) if (!l.damaged) onVan.set(l.productVariantId, (onVan.get(l.productVariantId) ?? 0) + l.quantityOnHand);
      const from = this.ids.warehouses[this.repBranch(r)];
      const lines: { productVariantId: string; quantity: number }[] = [];
      for (const i of this.repItems[r]!) {
        const p = this.product(i);
        // ~2 days of his sales of this item, in whole boxes.
        const target = Math.max(4, Math.round(p.popularity * 5)) * p.perBox;
        const need = target - (onVan.get(p.variantId) ?? 0);
        if (need < p.perBox) continue;
        const pieces = Math.ceil(need / p.perBox) * p.perBox;
        if (this.have(from, p.variantId) < pieces) continue;
        lines.push({ productVariantId: p.variantId, quantity: pieces });
        // Reserved now: the branch's other reps load at the same time.
        this.move(from, p.variantId, -pieces);
      }
      if (!lines.length) return;
      let loadId: string | null = null;
      try {
        const load = await rep.post<{ id: string }>('/van-loads', { lines });
        loadId = load.id;
        await staff.post(`/stock-transfers/${load.id}/dispatch`);
      } catch (err) {
        for (const l of lines) this.move(from, l.productVariantId, l.quantity);
        if (loadId) await staff.post(`/stock-transfers/${loadId}/cancel`, {}).catch((e: unknown) => this.fail(`cancel van load rep${r + 1}`, e));
        throw err;
      }
      await rep.post(`/van-loads/${loadId}/receive`, {});
    }, (r, err) => this.fail(`van load rep${r + 1}`, err));
  }

  private async repSales(): Promise<void> {
    const { day } = this.day;
    const before = this.rt.repInvoices.length;
    const dayIndex = Math.round(Date.parse(`${day}T12:00:00Z`) / 86_400_000);
    await Promise.all(
      this.ids.reps.map(async (_, r) => {
        const rep = this.reps[r]!;
        // Each rep has his own random stream so the twelve run in parallel deterministically.
        const rand = mulberry32(seedOf(day) + r * 101);
        let van: Map<string, number>;
        try {
          const stock = await rep.get<{ productVariantId: string; quantityOnHand: number; damaged: boolean }[]>('/van-loads/my-van/stock');
          van = new Map(stock.filter((l) => !l.damaged).map((l) => [l.productVariantId, l.quantityOnHand]));
        } catch (err) {
          this.fail(`rep${r + 1} van stock`, err);
          return;
        }
        const shops = this.cat.customers.map((c, i) => [c, i] as const).filter(([c]) => c.repIndex === r).map(([, i]) => i);
        const visits = 14 + Math.floor(rand() * 7);
        for (let k = 0; k < visits; k++) {
          const ci = shops[(dayIndex * 17 + k) % shops.length]!;
          const customerId = this.ids.customers[ci]!;
          const lines = [];
          let total = 0;
          const want = 3 + Math.floor(rand() * 6);
          const items = this.repItems[r]!;
          const used = new Set<number>();
          for (let t = 0; t < want * 3 && lines.length < want; t++) {
            const i = items[Math.floor(rand() * items.length)]!;
            if (used.has(i)) continue;
            used.add(i);
            const p = this.product(i);
            const boxes = 1 + Math.floor(rand() * 3);
            const pieces = boxes * p.perBox;
            if ((van.get(p.variantId) ?? 0) < pieces) continue;
            const byBox = p.boxesPerCarton > 1;
            const price = byBox ? p.wholesale * p.perBox : Math.round(p.wholesale * 0.98 * p.perBox);
            lines.push({ productVariantId: p.variantId, unitOfMeasureId: byBox ? this.ids.units.box : this.ids.units.carton, quantity: boxes, unitPrice: money(price), taxRuleIds: [] });
            total += price * boxes;
            van.set(p.variantId, (van.get(p.variantId) ?? 0) - pieces);
            this.sell(p.variantId, pieces);
          }
          if (!lines.length) continue;
          try {
            const invoice = await rep.post<{ id: string }>('/sales-invoices', { customerId, invoiceDate: day, directLines: lines });
            const roll = rand();
            const paid = roll < 0.8 ? total : roll < 0.95 ? Math.round((total * (50 + Math.floor(rand() * 40))) / 100) : 0;
            await rep.post(`/sales-invoices/${invoice.id}/post`, paid > 0 ? { collect: { amount: money(paid), paymentMethod: 'cash' } } : {});
            if (paid < total) this.rt.openSales.push({ id: invoice.id, party: customerId, open: total - paid, date: day, kind: 'retail' });
            this.rt.repInvoices.push({ id: invoice.id, rep: r, date: day });
          } catch (err) {
            this.fail(`rep${r + 1} sale`, err);
          }
        }
      }),
    );
    this.ctx.log(`    ${this.rt.repInvoices.length - before} rep invoices`);
  }

  private async vanSettlements(): Promise<void> {
    await pool(this.ids.reps.map((_, r) => r), 4, async (r, w) => {
      const rep = this.reps[r]!;
      const staff = this.acc[w]!;
      const created = await rep.post<{ id: string; cashExpectedMinorUnits: string; lines: { id: string; expected: number }[] }>('/van-settlements', {});
      const rand = mulberry32(seedOf(this.day.day) + 5000 + r);
      const stockShort = created.lines.length > 0 && rand() < 0.08;
      const cashShort = rand() < 0.06;
      const cash = Number(created.cashExpectedMinorUnits);
      const shortLine = stockShort ? Math.floor(rand() * created.lines.length) : -1;
      await rep.patch(`/van-settlements/${created.id}`, {
        lines: created.lines.map((l, k) => ({ id: l.id, counted: k === shortLine ? Math.max(0, l.expected - 1) : l.expected })),
        cashCountedMinorUnits: String(cashShort ? Math.max(0, cash - (5_000 + Math.floor(rand() * 15_000))) : cash),
      });
      const short = stockShort || cashShort;
      const approved = await staff.post<{ unloadTransferId: string | null; unloadDamagedTransferId: string | null }>(`/van-settlements/${created.id}/approve`, {
        handOverTreasuryId: this.ids.treasuries.cash[this.repBranch(r)],
        ...(short ? { cashTreatment: cashShort ? 'rep' : undefined, stockTreatment: stockShort ? 'rep' : undefined, loanInstallments: 1 } : {}),
      });
      // The storekeeper receives what came back (damaged returns go to the branch's damaged location every evening).
      for (const id of [approved.unloadTransferId, approved.unloadDamagedTransferId]) if (id) await staff.post(`/stock-transfers/${id}/receive`, {});
    }, (r, err) => this.fail(`van settlement rep${r + 1}`, err));
  }

  // ───────────────────────────────── wholesale ─────────────────────────────────

  private async wholesaleOrders(): Promise<void> {
    const hq = this.ids.warehouses.hq;
    const count = this.day.int(68, 86);
    const orders: { customerId: string; lines: { i: number; cartons: number; price: number }[] }[] = [];
    for (let n = 0; n < count; n++) {
      const customerId = this.ids.customers[this.day.int(0, 29)]!;
      const want = this.day.int(3, 9);
      const lines: { i: number; cartons: number; price: number }[] = [];
      const used = new Set<number>();
      for (let t = 0; t < want * 3 && lines.length < want; t++) {
        const i = this.pickProduct();
        if (used.has(i)) continue;
        used.add(i);
        const p = this.product(i);
        const cartons = this.day.int(1, 3);
        const pieces = cartons * p.perBox * p.boxesPerCarton;
        if (this.have(hq, p.variantId) - pieces < this.hqTarget(i) * 0.1) continue;
        this.move(hq, p.variantId, -pieces);
        this.sell(p.variantId, pieces);
        lines.push({ i, cartons, price: Math.round(p.wholesale * 0.98 * p.perBox * p.boxesPerCarton) });
      }
      if (lines.length) orders.push({ customerId, lines });
    }
    await pool(orders, 5, async (o, w) => {
      const api = this.acc[w]!;
      let orderId: string | null = null;
      try {
        await this.wholesaleOrder(api, o, (id) => (orderId = id));
      } catch (err) {
        // A real clerk cancels an order he can't deliver, so its stock isn't held for nothing.
        if (orderId) await api.post(`/sales-orders/${orderId}/cancel`, {}).catch((e: unknown) => this.fail('cancel undeliverable order', e));
        throw err;
      }
    }, (_, err) => this.fail('wholesale order', err));
    this.ctx.log(`    ${orders.length} wholesale orders`);
  }

  private async wholesaleOrder(api: SimApiClient, o: { customerId: string; lines: { i: number; cartons: number; price: number }[] }, onOrder: (id: string) => void): Promise<void> {
    const hq = this.ids.warehouses.hq;
    {
      const order = await api.post<{ id: string; lines: { id: string; productVariantId: string }[] }>('/sales-orders', {
        customerId: o.customerId,
        orderDate: this.day.day,
        lines: o.lines.map((l) => ({ productVariantId: this.ids.products[l.i]!.variantId, unitOfMeasureId: this.ids.units.carton, quantity: l.cartons, unitPrice: money(l.price), taxRuleIds: [] })),
      });
      onOrder(order.id);
      await api.post(`/sales-orders/${order.id}/confirm`);
      const lineOf = (i: number) => order.lines.find((x) => x.productVariantId === this.ids.products[i]!.variantId)!.id;
      const delivery = await api.post<{ id: string }>('/deliveries', {
        salesOrderId: order.id,
        warehouseId: hq,
        lines: o.lines.map((l) => ({ salesOrderLineId: lineOf(l.i), quantityDelivered: l.cartons })),
      });
      await api.post(`/deliveries/${delivery.id}/confirm`);
      this.rt.pendingDeliveries.push({
        deliveryId: delivery.id,
        orderId: order.id,
        customerId: o.customerId,
        lines: o.lines.map((l) => ({ orderLineId: lineOf(l.i), qty: l.cartons, price: l.price })),
      });
    }
  }

  private async trips(): Promise<void> {
    const pending = this.rt.pendingDeliveries.splice(0);
    if (!pending.length) return;
    const trucks = this.ids.vehicles.map((v, i) => ({ v, i })).filter(({ v }) => !v.warehouseId);
    const perTrip = 16;
    const batches: PendingDelivery[][] = [];
    for (let k = 0; k < pending.length; k += perTrip) batches.push(pending.slice(k, k + perTrip));
    // Each truck runs its trips one after the other; the three trucks in parallel.
    await Promise.all(
      trucks.map(async ({ v, i }, t) => {
        const driver = this.drivers[v.driverIndex]!;
        const driverEmployeeId = this.ids.drivers[v.driverIndex]!.employeeId;
        const staff = this.acc[t % this.acc.length]!;
        const rand = mulberry32(seedOf(this.day.day) + 900 + t);
        for (let b = t; b < batches.length; b += trucks.length) {
          const batch = batches[b]!;
          let tripId: string | null = null;
          let isOut = false;
          try {
            const trip = await staff.post<{ id: string }>('/vehicle-trips', {
              vehicleId: v.id,
              tripDate: this.day.day,
              driverEmployeeId,
              route: this.day.pick(['العبور - مدينة نصر', 'الجيزة - أكتوبر', 'الإسكندرية الطريق الصحراوي', 'شبرا - المعادي']),
              deliveryIds: batch.map((d) => d.deliveryId),
            });
            tripId = trip.id;
            await driver.post(`/vehicle-trips/${trip.id}/out`, { odometerOut: this.drive(i, 1) });
            isOut = true;
            for (const d of batch) {
              const returned = rand() < 0.03;
              await driver.post(`/vehicle-trips/${trip.id}/deliveries/${d.deliveryId}/mark`, returned ? { result: 'returned', note: 'المحل مقفول' } : { result: 'delivered' });
              (returned ? this.rt.pendingDeliveries : this.rt.delivered).push(d);
            }
            await driver.post(`/vehicle-trips/${trip.id}/return`, { odometerIn: this.drive(i, 40 + Math.floor(rand() * 120)) });
          } catch (err) {
            this.fail(`trip truck ${i + 1}`, err);
            // Bring the truck back so its next trip can go out.
            if (tripId && isOut) await driver.post(`/vehicle-trips/${tripId}/return`, { odometerIn: this.drive(i, 30) }).catch((e: unknown) => this.fail(`trip truck ${i + 1} return after failure`, e));
            // Not on a finished trip: deliver tomorrow.
            for (const d of batch) if (!this.rt.delivered.includes(d) && !this.rt.pendingDeliveries.includes(d)) this.rt.pendingDeliveries.push(d);
          }
        }
      }),
    );
  }

  private async invoiceDelivered(): Promise<void> {
    const list = this.rt.delivered.splice(0);
    await pool(list, 5, async (d, w) => {
      const api = this.acc[w]!;
      const invoice = await api.post<{ id: string }>('/sales-invoices', {
        salesOrderId: d.orderId,
        invoiceDate: this.day.day,
        dueDate: addDays(this.day.day, 30),
        lines: d.lines.map((l) => ({ salesOrderLineId: l.orderLineId, quantityInvoiced: l.qty, taxRuleIds: [] })),
      });
      await api.post(`/sales-invoices/${invoice.id}/post`);
      this.rt.openSales.push({ id: invoice.id, party: d.customerId, open: d.lines.reduce((s, l) => s + l.qty * l.price, 0), date: this.day.day, kind: 'wholesale' });
    }, (d, err) => {
      this.fail('invoice from order', err);
      this.rt.delivered.push(d);
    });
    this.ctx.log(`    ${list.length} invoices from orders`);
  }

  // ───────────────────────────────── office ─────────────────────────────────

  private async officeWork(): Promise<void> {
    const tasks: { label: string; run: (api: SimApiClient) => Promise<void> }[] = [];
    const { day } = this.day;
    const d = this.day;

    // Wholesale customers pay invoices older than ~3 weeks: transfer, cheque or cash.
    const byCustomer = new Map<string, (Doc & { kind: string })[]>();
    for (const inv of this.rt.openSales) {
      if (inv.open <= 0) continue;
      const age = ageDays(inv.date, day);
      if (inv.kind === 'wholesale' ? age >= 18 : age >= 4) byCustomer.set(inv.party, [...(byCustomer.get(inv.party) ?? []), inv]);
    }
    for (const [customerId, invoices] of byCustomer) {
      const wholesale = invoices[0]!.kind === 'wholesale';
      if (d.chance(wholesale ? 0.45 : 0.35)) continue;
      const chosen = invoices.slice(0, wholesale ? 6 : 3);
      const allocations = chosen.map((inv) => ({ salesInvoiceId: inv.id, allocatedAmount: money(inv.open) }));
      const amount = chosen.reduce((s, inv) => s + inv.open, 0);
      for (const inv of chosen) inv.open = 0;
      const roll = d.rand();
      const method = !wholesale ? 'cash' : roll < 0.4 ? 'bank_transfer' : roll < 0.85 ? 'check' : 'cash';
      const ci = this.ids.customers.indexOf(customerId);
      const branch = this.cat.customers[ci]?.branch ?? 'hq';
      const due = addDays(day, d.int(0, 20));
      const n = this.nextSeq();
      tasks.push({
        label: `receipt ${method}`,
        run: async (api) => {
          const created = await api.post<{ id: string }>('/payments-received', {
            customerId,
            amount: money(amount),
            paymentMethod: method,
            paymentDate: day,
            treasuryId: method === 'bank_transfer' ? this.ids.treasuries.bank : method === 'cash' ? this.ids.treasuries.cash[branch] : null,
            referenceNumber: method === 'bank_transfer' ? `TRX-${day.replace(/-/g, '')}-${n}` : null,
            cheque: method === 'check' ? { number: `${100000 + n}`, bank: d.pick(['البنك الأهلي', 'بنك مصر', 'CIB', 'بنك القاهرة']), dueDate: due } : null,
            allocations,
          });
          await api.post(`/payments-received/${created.id}/post`);
          if (method === 'check') this.rt.cheques.push({ id: created.id, due, status: 'in_hand' });
        },
      });
    }

    // Cheques: collect what's due (5% bounce), re-present bounced ones after three days.
    for (const c of this.rt.cheques) {
      if (c.status === 'in_hand' && c.due <= day) {
        const bounce = d.chance(0.05) && !c.bouncedOn;
        tasks.push({
          label: bounce ? 'cheque bounce' : 'cheque collect',
          run: async (api) => {
            if (bounce) {
              await api.post(`/cheques/received/${c.id}/bounce`, { date: day, reason: 'رصيد غير كافٍ' });
              c.status = 'bounced';
              c.bouncedOn = day;
            } else {
              await api.post(`/cheques/received/${c.id}/collect`, { treasuryId: this.ids.treasuries.bank, date: day });
              c.due = '9999-12-31';
            }
          },
        });
      } else if (c.status === 'bounced' && c.bouncedOn && ageDays(c.bouncedOn, day) >= 3) {
        tasks.push({
          label: 'cheque represent',
          run: async (api) => {
            await api.post(`/cheques/received/${c.id}/represent`, { date: day, reason: 'العميل طلب إعادة التقديم' });
            c.status = 'in_hand';
            c.due = addDays(day, 1);
          },
        });
      }
    }

    // Supplier payments: invoices two weeks old, from the bank while it can.
    const treasuries = await this.acc[0]!.get<{ id: string; balance: { amountMinorUnits: string } }[]>('/treasuries');
    const balance = new Map(treasuries.map((t) => [t.id, Number(t.balance.amountMinorUnits)]));
    const bySupplier = new Map<string, Doc[]>();
    for (const inv of this.rt.openPurchases) if (inv.open > 0 && ageDays(inv.date, day) >= 14) bySupplier.set(inv.party, [...(bySupplier.get(inv.party) ?? []), inv]);
    let paid = 0;
    for (const [supplierId, invoices] of bySupplier) {
      if (paid >= 11) break;
      const amount = invoices.reduce((s, inv) => s + inv.open, 0);
      const bank = [this.ids.treasuries.bank, this.ids.treasuries.bank2].find((b) => (balance.get(b) ?? 0) - amount > 50_000_000);
      if (!bank) continue;
      balance.set(bank, balance.get(bank)! - amount);
      const allocations = invoices.map((inv) => ({ purchaseInvoiceId: inv.id, allocatedAmount: money(inv.open) }));
      for (const inv of invoices) inv.open = 0;
      paid += 1;
      const n = this.nextSeq();
      tasks.push({
        label: 'supplier payment',
        run: async (api) => {
          const payment = await api.post<{ id: string }>('/supplier-payments', {
            supplierId,
            amount: money(amount),
            paymentMethod: 'bank_transfer',
            paymentDate: day,
            treasuryId: bank,
            referenceNumber: `OUT-${day.replace(/-/g, '')}-${n}`,
            allocations,
          });
          await api.post(`/supplier-payments/${payment.id}/post`);
        },
      });
    }

    // Expenses: ~55 small vouchers a day from the branch boxes; the monthly bills on their days.
    const branches: BranchKey[] = ['hq', 'hq', 'hq', 'giza', 'alex'];
    const kinds: [string, number, number, string][] = [
      ['hospitality', 50, 400, 'ضيافة ومستلزمات نظافة'],
      ['loading', 200, 1500, 'عمالة تحميل وتفريغ'],
      ['stationery', 50, 600, 'أدوات مكتبية ومطبوعات'],
      ['tolls', 20, 250, 'كارتة وانتظار عربيات'],
    ];
    const vouchers = d.int(48, 62);
    for (let k = 0; k < vouchers; k++) {
      const [key, lo, hi, text] = d.pick(kinds);
      const branch = d.pick(branches);
      const amount = d.int(lo, hi) * 100;
      tasks.push({
        label: 'expense voucher',
        run: (api) => api.post('/treasury-vouchers', { kind: 'expense', voucherDate: day, treasuryId: this.ids.treasuries.cash[branch], categoryId: this.ids.expense[key], amountMinorUnits: String(amount), description: text }).then(() => undefined),
      });
    }
    const dom = Number(day.slice(8));
    if (dom >= 5 && !this.rt.once[`bills-${monthOf(day)}`]) {
      this.rt.once[`bills-${monthOf(day)}`] = day;
      for (const branch of ['hq', 'giza', 'alex'] as BranchKey[]) {
        tasks.push({ label: 'utilities bill', run: (api) => api.post('/treasury-vouchers', { kind: 'expense', voucherDate: day, treasuryId: this.ids.treasuries.bank, categoryId: this.ids.expense.utilities, branchId: this.ids.branches[branch], amountMinorUnits: String(d.int(4000, 12000) * 100), description: 'فاتورة الكهرباء والمياه' }).then(() => undefined) });
        tasks.push({ label: 'internet bill', run: (api) => api.post('/treasury-vouchers', { kind: 'expense', voucherDate: day, treasuryId: this.ids.treasuries.bank, categoryId: this.ids.expense.internet, branchId: this.ids.branches[branch], amountMinorUnits: '180000', description: 'باقة الإنترنت والتليفونات' }).then(() => undefined) });
        if (this.ids.expense.rent) {
          tasks.push({ label: 'premises rent', run: (api) => api.post('/treasury-vouchers', { kind: 'expense', voucherDate: day, treasuryId: this.ids.treasuries.bank, categoryId: this.ids.expense.rent, branchId: this.ids.branches[branch], amountMinorUnits: String((branch === 'hq' ? 90_000 : 35_000) * 100), description: 'إيجار المخزن والفرع', counterparty: 'المالك' }).then(() => undefined) });
        }
      }
    }

    // Fuel: ~7 fill-ups a day, 70% from the driver's custody, the rest on a station's account.
    const fills = d.int(5, 9);
    for (let k = 0; k < fills; k++) {
      const vi = d.int(0, this.ids.vehicles.length - 1);
      const v = this.ids.vehicles[vi]!;
      const truck = !v.warehouseId;
      const liters = truck ? d.int(60, 95) : d.int(25, 42);
      const price = truck ? 1450 : 1575;
      const custody = d.chance(0.7);
      const station = this.ids.stations[v.branch === 'giza' ? 1 : v.branch === 'alex' ? 2 : 0]!;
      const km = d.int(60, 220);
      tasks.push({
        label: custody ? 'fuel (custody)' : 'fuel (station account)',
        run: (api) =>
          api
            .post('/vehicle-fuel-logs', {
              vehicleId: v.id,
              fuelDate: day,
              liters,
              amountMinorUnits: String(liters * price),
              odometer: this.drive(vi, km),
              ...(custody ? { treasuryId: this.ids.treasuries.driverCustody[v.driverIndex], stationName: 'محطة على الطريق' } : { paymentMethod: 'account', supplierId: station }),
            })
            .then(() => undefined),
      });
    }

    // Maintenance: ~15 a month at the two workshops.
    if (d.chance(0.6)) {
      const vi = d.int(0, this.ids.vehicles.length - 1);
      const v = this.ids.vehicles[vi]!;
      tasks.push({
        label: 'maintenance',
        run: (api) =>
          api
            .post('/vehicle-services', {
              vehicleId: v.id,
              serviceDate: day,
              supplierId: this.ids.workshops[v.warehouseId ? 0 : 1],
              paymentMethod: 'supplier',
              odometer: this.drive(vi, 5),
              items: [
                { description: d.pick(['تغيير زيت وفلاتر', 'تيل فرامل', 'كاوتش', 'كشف كهرباء', 'عفشة']), amountMinorUnits: String(d.int(600, 4500) * 100) },
              ],
            })
            .then(() => undefined),
      });
    }

    await pool(tasks, 5, (t, w) => t.run(this.acc[w]!), (t, err) => this.fail(t.label, err));
    this.rt.openSales = this.rt.openSales.filter((s) => s.open > 0);
    this.rt.openPurchases = this.rt.openPurchases.filter((s) => s.open > 0);
    this.rt.cheques = this.rt.cheques.filter((c) => c.due !== '9999-12-31');
    const count = (l: string) => tasks.filter((t) => t.label.startsWith(l)).length;
    this.ctx.log(`    office: ${count('receipt')} receipts, ${count('cheque')} cheque steps, ${count('supplier')} supplier payments, ${count('expense')} expenses, ${count('fuel')} fuel, ${count('maint')} maintenance`);
  }

  private async salesReturns(): Promise<void> {
    const { day } = this.day;
    const candidates = this.rt.repInvoices.filter((x) => x.date < day && ageDays(x.date, day) <= 6);
    const count = Math.min(candidates.length, this.day.int(11, 19));
    const chosen = new Set<(typeof candidates)[number]>();
    while (chosen.size < count) chosen.add(this.day.pick(candidates));
    await pool([...chosen], 5, async (inv, w) => {
      const api = this.acc[w]!;
      const invoice = await api.get<{ salesOrderId: string | null }>(`/sales-invoices/${inv.id}`);
      if (!invoice.salesOrderId) throw new Error(`invoice ${inv.id} has no order behind it`);
      const [row] = await api.get<{ id: string }[]>(`/deliveries?salesOrderId=${invoice.salesOrderId}`);
      if (!row) throw new Error(`no delivery for invoice ${inv.id}`);
      const delivery = await api.get<{ lines: { id: string }[] }>(`/deliveries/${row.id}`);
      const line = delivery.lines[0];
      if (!line) return;
      const damaged = this.day.chance(0.3);
      const created = await api.post<{ id: string }>('/sales-returns', {
        deliveryId: row.id,
        returnDate: day,
        notes: damaged ? 'مرتجع تالف من المحل' : 'مرتجع سليم - العميل لم يبعه',
        lines: [{ deliveryLineId: line.id, quantityReturned: 1, condition: damaged ? 'damaged' : 'sellable', reason: damaged ? 'عبوة تالفة' : 'بطء بيع' }],
      });
      await api.post(`/sales-returns/${created.id}/confirm`);
    }, (_, err) => this.fail('sales return', err));
    this.rt.repInvoices = this.rt.repInvoices.filter((x) => ageDays(x.date, day) <= 6);
  }

  private async custodyTopUps(): Promise<void> {
    await pool(this.ids.vehicles, 5, async (v, w) => {
      const custody = this.ids.treasuries.driverCustody[v.driverIndex]!;
      await this.acc[w]!.post('/treasury-vouchers', {
        kind: 'transfer',
        voucherDate: this.day.day,
        treasuryId: this.ids.treasuries.cash[v.branch],
        toTreasuryId: custody,
        amountMinorUnits: String((v.warehouseId ? 2_500 : 6_000) * 100),
        description: 'تغذية عهدة السواق للبنزين',
      });
    }, (_, err) => this.fail('custody top-up', err));
  }

  private async rent(): Promise<void> {
    const api = this.acc[0]!;
    await api.post('/vehicle-rent-contracts/generate');
    const drafts = await api.get<{ id: string }[]>('/vehicle-rent-charges?status=draft');
    if (drafts.length) {
      await api.post('/vehicle-rent-charges/post', { ids: drafts.map((c) => c.id) });
      this.ctx.log(`    rent: ${drafts.length} months posted`);
    }
  }

  private async depositCash(): Promise<void> {
    const api = this.acc[0]!;
    const balances = await api.get<{ id: string; balance: { amountMinorUnits: string } }[]>('/treasuries');
    const floats: [string, number, string][] = [
      [this.ids.treasuries.cash.hq, 30_000_000, this.ids.treasuries.bank],
      [this.ids.treasuries.cash.giza, 5_000_000, this.ids.treasuries.bank2],
      [this.ids.treasuries.cash.alex, 5_000_000, this.ids.treasuries.bank2],
    ];
    for (const [id, float, bank] of floats) {
      const balance = Number(balances.find((t) => t.id === id)?.balance.amountMinorUnits ?? 0);
      const amount = Math.floor((balance - float) / 100_000) * 100_000;
      if (amount <= 0) continue;
      await api.post('/treasury-vouchers', { kind: 'transfer', voucherDate: this.day.day, treasuryId: id, toTreasuryId: bank, amountMinorUnits: String(amount), description: 'إيداع نقدية بالبنك' });
    }
  }

  // ───────────────────────────────── one-off cases and month end ─────────────────────────────────

  private async oneOffs(): Promise<void> {
    const { day } = this.day;
    const api = this.acc[0]!;
    const once = async (key: string, when: boolean, fn: () => Promise<void>) => {
      if (!when || this.rt.once[key]) return;
      this.rt.once[key] = day;
      try {
        await fn();
        this.ctx.log(`    one-off: ${key}`);
      } catch (err) {
        this.fail(`one-off ${key}`, err);
      }
    };
    await once('loan', day >= '2026-10-15', async () => {
      const loan = await api.post<{ id: string }>('/hr/loans', { employeeId: this.ids.employees[40]!, amountMinorUnits: '900000', installmentCount: 6, firstMonth: '2026-11', reason: 'سلفة ظروف عائلية' });
      await api.post(`/hr/loans/${loan.id}/approve`, {});
      await api.post(`/hr/loans/${loan.id}/disburse`, { treasuryId: this.ids.treasuries.cash.hq, date: day });
    });
    await once('leave', day >= '2026-10-20', async () => {
      const types = await api.get<{ id: string; name: string; hasBalance: boolean }[]>('/hr/leave-types');
      const type = types.find((t) => t.hasBalance) ?? types[0] ?? (await api.post<{ id: string }>('/hr/leave-types', { name: 'إجازة اعتيادية', payPercent: 100, hasBalance: true, annualDays: 21, maxCarryOver: 0 }));
      // An accountant (attendance tracked): employees 27..31 are the accountants in the catalog.
      const employeeId = this.ids.employees[this.cat.employees.findIndex((e) => e.role === 'accountant') + 2]!;
      const leave = await api.post<{ id: string }>('/hr/leave-requests', { employeeId, leaveTypeId: type.id, startDate: '2026-10-25', endDate: '2026-10-26', reason: 'ظرف عائلي' });
      await this.ctx.owner.post(`/hr/leave-requests/${leave.id}/approve`, {});
    });
    await once('credit-limit breach', day >= '2026-10-22', async () => {
      // A shop asks for far more than its 15,000 limit on credit: the rep can't override, so it must be refused.
      const rep = this.reps[0]!;
      const customerId = this.ids.customers[this.cat.customers.findIndex((c) => c.repIndex === 0)]!;
      const stock = await rep.get<{ productVariantId: string; quantityOnHand: number; damaged: boolean }[]>('/van-loads/my-van/stock');
      const top = stock.filter((l) => !l.damaged).sort((a, b) => b.quantityOnHand - a.quantityOnHand)[0];
      if (!top) return;
      const i = this.ids.products.findIndex((p) => p.variantId === top.productVariantId);
      const p = this.product(i);
      const invoice = await rep.post<{ id: string }>('/sales-invoices', { customerId, invoiceDate: day, directLines: [{ productVariantId: p.variantId, quantity: top.quantityOnHand, unitPrice: money(Math.max(p.wholesale, Math.ceil(2_000_000 / top.quantityOnHand))), taxRuleIds: [] }] });
      try {
        await rep.post(`/sales-invoices/${invoice.id}/post`, {});
        this.ctx.log('    credit-limit breach: the post was ACCEPTED (unexpected)');
        this.rt.openSales.push({ id: invoice.id, party: customerId, open: 2_000_000, date: day, kind: 'retail' });
      } catch (err) {
        this.ctx.log(`    credit-limit breach refused as expected: ${describe(err)}`);
        await rep.delete(`/sales-invoices/${invoice.id}`).catch((e: unknown) => this.fail('delete refused draft', e));
      }
    });
    await once('invoice void', day >= '2026-11-12', async () => {
      // A wrong posted wholesale invoice: the system's way is a full return of its delivery (credit note follows).
      const target = this.rt.openSales.find((s) => s.kind === 'wholesale');
      if (!target) return;
      const refused = await api.post(`/sales-invoices/${target.id}/cancel`).then(() => null, (err: unknown) => describe(err));
      this.ctx.log(`    invoice void: plain cancel of a posted invoice → ${refused ?? 'ACCEPTED (unexpected)'}`);
      const invoice = await api.get<{ salesOrderId: string | null }>(`/sales-invoices/${target.id}`);
      const deliveries = await api.get<{ id: string }[]>(`/deliveries?salesOrderId=${invoice.salesOrderId}`);
      for (const row of deliveries) {
        const delivery = await api.get<{ lines: { id: string; quantityDelivered: number }[] }>(`/deliveries/${row.id}`);
        const back = await api.post<{ id: string }>('/sales-returns', {
          deliveryId: row.id,
          returnDate: day,
          notes: 'إلغاء فاتورة صدرت بالغلط - مرتجع كامل',
          lines: delivery.lines.map((l) => ({ deliveryLineId: l.id, quantityReturned: l.quantityDelivered, condition: 'sellable', reason: 'فاتورة بالغلط' })),
        });
        await api.post(`/sales-returns/${back.id}/confirm`);
      }
      target.open = 0;
    });
    await once('rent month void', day >= '2026-11-10', async () => {
      const posted = await api.get<{ id: string; status: string }[]>('/vehicle-rent-charges?status=posted');
      const charge = posted[posted.length - 1];
      if (charge) await api.post(`/vehicle-rent-charges/${charge.id}/void`, { reason: 'تسجيل شهر بالغلط' });
    });
  }

  private async monthEnd(): Promise<void> {
    const { day } = this.day;
    const month = monthOf(day);
    const api = this.acc[0]!;
    const from = `${month}-01`;

    // Station bills: everything on account this month.
    for (const station of this.ids.stations) {
      try {
        const logs = await api.get<{ id: string; amount: { amountMinorUnits: string } }[]>(`/vehicle-fuel-logs?supplierId=${station}&unbilled=true&to=${day}`);
        if (!logs.length) continue;
        const total = logs.reduce((s, l) => s + Number(l.amount.amountMinorUnits), 0);
        await api.post('/fleet-station-bills', { supplierId: station, billDate: day, periodFrom: from, periodTo: day, supplierInvoiceNumber: `ST-${month}-${station.slice(0, 4)}`, fuelLogIds: logs.map((l) => l.id), stationTotalMinorUnits: String(total) });
        this.ctx.log(`    station bill: ${logs.length} fill-ups`);
      } catch (err) {
        this.fail('station bill', err);
      }
    }

    // Stocktake of the Giza warehouse: two small differences.
    try {
      const count = await api.post<{ id: string }>('/stock-counts', { kind: 'stocktake', warehouseId: this.ids.warehouses.giza, countDate: day, notes: `جرد آخر الشهر ${month}` });
      await api.post(`/stock-counts/${count.id}/load-stock`, {});
      const full = await api.get<{ lines: { productVariantId: string; locationId: string; lotNumber: string | null; systemQuantity: number }[] }>(`/stock-counts/${count.id}`);
      const lines = full.lines.map((l, k) => ({
        productVariantId: l.productVariantId,
        locationId: l.locationId,
        lotNumber: l.lotNumber,
        countedQuantity: k === 3 ? Math.max(0, l.systemQuantity - 2) : k === 11 ? l.systemQuantity + 1 : l.systemQuantity,
      }));
      if (lines.length) await api.post(`/stock-counts/${count.id}/lines`, { lines });
      await api.post(`/stock-counts/${count.id}/post`);
      this.ctx.log(`    stocktake Giza: ${lines.length} lines`);
    } catch (err) {
      this.fail('stocktake', err);
    }
    await this.waitOutbox('before commissions');

    // Commissions (the reps are employees: their commission goes into payroll), then payroll.
    try {
      const sheet = await api.post<{ id: string }>('/commission-sheets', { month });
      const approved = await api.post<{ lines: { settlement: string; settled?: boolean }[] }>(`/commission-sheets/${sheet.id}/approve`);
      if (approved.lines.some((l) => l.settlement === 'treasury' && !l.settled)) await api.post(`/commission-sheets/${sheet.id}/pay`, { treasuryId: this.ids.treasuries.cash.hq, date: day });
      this.ctx.log(`    commission sheet ${month}: ${approved.lines.length} lines`);
    } catch (err) {
      this.fail('commission sheet', err);
    }
    await this.waitOutbox('before payroll');
    try {
      let run = await api.post<{ id: string }>('/hr/payroll-runs', { month, notes: `مرتبات ${month}` });
      await api.post(`/hr/payroll-runs/${run.id}/post`);
      if (month === '2026-11') {
        // The planned correction: reverse it (a wrong allowance found) and run it again.
        await this.waitOutbox('payroll posted');
        // Reversing creates the corrected draft in the same step (replacedByRun): post that one.
        const reversed = await api.post<{ replacedByRun: { id: string } | null }>(`/hr/payroll-runs/${run.id}/reverse`, { reason: 'تصحيح بدل انتقال', date: day });
        await this.waitOutbox('payroll reversed');
        if (!reversed.replacedByRun) throw new Error('the reversal made no corrected draft');
        run = reversed.replacedByRun;
        await api.post(`/hr/payroll-runs/${run.id}/post`);
      }
      await this.waitOutbox('payroll posted');
      await api.post(`/hr/payroll-runs/${run.id}/pay`, { treasuryId: this.ids.treasuries.bank, date: day });
      this.ctx.log(`    payroll ${month} posted and paid`);
    } catch (err) {
      this.fail('payroll', err);
    }
  }
}
