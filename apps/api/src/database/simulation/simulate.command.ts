// Loaded first, as a side effect: this CLI reads DATABASE_URL directly (same as the sibling commands).
import 'dotenv/config';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { seedCorePlan } from '../public/seed-plans.command';
import { provisionTenant } from '../tenant/provisioning.service';
import { buildCatalog } from './sim-catalog';
import { SimApiClient, type CallStat } from './sim-api-client';
import { setUpCompany, type SimIds } from './sim-setup';

/**
 * Whole-program simulation of Alomda (roadmap item 5, owner's go-ahead 2026-12-02): a separate tenant filled with two
 * months of a distributor's work through the real API, then checked. Local only.
 *
 *   pnpm --filter api exec ts-node -P tsconfig.json src/database/simulation/simulate.command.ts \
 *     --phase setup|days|check --schema alomda_sim --api http://localhost:4020 --out <dir> [--from 2026-10-01 --to 2026-11-30]
 *
 * The API must run with the simulation clock (launch config `api-sim`: NODE_OPTIONS=--require sim-clock.cjs,
 * SIM_CLOCK_FILE=<out>/clock.json, NODE_ENV=test so logins aren't throttled — the schedulers that test mode switches
 * off are called explicitly by the run instead). `<out>` keeps the ids (state.json), the clock and the logs.
 */
function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

export interface SimContext {
  schema: string;
  apiUrl: string;
  out: string;
  stats: Map<string, CallStat>;
  log: (s: string) => void;
  /** Moves the API's clock to `iso` (local time) and waits until it took it. */
  setClock: (iso: string) => Promise<void>;
  owner: SimApiClient;
  client: (label: string, email: string, password: string) => SimApiClient;
}

const OWNER = { email: 'owner@alomda-sim.local', password: 'Sim@2026owner', name: 'مدير النظام' };

async function main(): Promise<void> {
  const phase = arg('phase', 'setup');
  const schema = arg('schema', 'alomda_sim');
  const apiUrl = arg('api', 'http://localhost:4020');
  const out = arg('out', '');
  if (!out) throw new Error('--out <dir> is required (state, clock and logs live there).');
  mkdirSync(out, { recursive: true });
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is not set.');

  const stats = new Map<string, CallStat>();
  const logFile = join(out, `${phase}.log`);
  const log = (s: string) => {
    const line = `[${new Date().toISOString().slice(11, 19)}] ${s}`;
    console.log(line);
    writeFileSync(logFile, `${line}\n`, { flag: 'a' });
  };
  const clockFile = join(out, 'clock.json');
  const setClock = async (iso: string) => {
    writeFileSync(clockFile, JSON.stringify({ fakeAt: new Date(iso).getTime(), realAt: Date.now() }));
    await new Promise((r) => setTimeout(r, 450));
  };
  const client = (label: string, email: string, password: string) => new SimApiClient(label, apiUrl, schema, email, password, stats);
  const owner = client('owner', OWNER.email, OWNER.password);
  const ctx: SimContext = { schema, apiUrl, out, stats, log, setClock, owner, client };
  const statePath = join(out, 'state.json');

  if (phase === 'setup') {
    if (existsSync(statePath)) throw new Error(`${statePath} exists: setup already ran. Use another --schema / --out.`);
    await setClock('2026-09-28T09:00:00');
    await seedCorePlan();
    const { PrismaClient } = await import('@prisma/client');
    const prisma = new PrismaClient();
    try {
      const existing = await prisma.tenant.findUnique({ where: { schemaName: schema } });
      if (existing) throw new Error(`Tenant "${schema}" already exists — the simulation needs a fresh one.`);
      await provisionTenant(prisma, databaseUrl, { name: 'العمدة (محاكاة)', schemaName: schema, owner: { email: OWNER.email, password: OWNER.password, fullName: OWNER.name } });
    } finally {
      await prisma.$disconnect();
    }
    await owner.login();
    const started = Date.now();
    const ids: SimIds = await setUpCompany(owner, buildCatalog(), schema, log);
    writeFileSync(statePath, JSON.stringify({ ids, done: [] as string[] }, null, 1));
    log(`setup done in ${Math.round((Date.now() - started) / 60000)} min`);
  } else if (phase === 'days') {
    const { runDays } = await import('./sim-days');
    const state = JSON.parse(readFileSync(statePath, 'utf8')) as { ids: SimIds; done: string[] };
    await owner.login();
    await runDays(ctx, state, statePath, arg('from', '2026-10-01'), arg('to', '2026-11-30'));
  } else if (phase === 'check') {
    const { runChecks } = await import('./sim-checks');
    const state = JSON.parse(readFileSync(statePath, 'utf8')) as { ids: SimIds };
    await owner.login();
    await runChecks(ctx, state.ids, arg('label', 'manual'));
  } else {
    throw new Error(`Unknown --phase ${phase}`);
  }
  writeFileSync(join(out, `stats-${phase}.json`), JSON.stringify(Object.fromEntries([...stats.entries()].sort((a, b) => b[1].totalMs - a[1].totalMs)), null, 1));
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[simulate] fatal:', err);
    process.exit(1);
  });
}
