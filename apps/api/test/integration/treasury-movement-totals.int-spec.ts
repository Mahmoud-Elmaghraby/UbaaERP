import { randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../src/database/tenant/kysely-client';
import { TreasuryMovementRegistry, type TreasuryMovementSource } from '../../src/shared/treasury/treasury-movements';
import { JournalTreasuryMovements } from '../../src/modules/accounting/infrastructure/journal-treasury-movements';
import { TreasuryVoucherMovements } from '../../src/modules/treasury/infrastructure/treasury-voucher-movements';
import { SalesTreasuryMovements } from '../../src/modules/sales/infrastructure/statements/sales-treasury-movements';
import { PurchasesTreasuryMovements } from '../../src/modules/purchases/infrastructure/statements/purchases-treasury-movements';
import { HrLoanMovements } from '../../src/modules/hr/infrastructure/hr-loan-movements';
import { HrPayrollMovements } from '../../src/modules/hr/infrastructure/hr-payroll-movements';
import { CommissionMovements } from '../../src/modules/sales/infrastructure/commission-movements';
import { FleetTreasuryMovements } from '../../src/modules/fleet/infrastructure/fleet-treasury-movements';
import { VanSettlementMovements } from '../../src/modules/inventory/infrastructure/van-settlement-movements';
import { localIsoDate } from '../../src/shared/time/local-date';
import { mainBranchId, openIntegrationDb, uniqueSuffix } from './tenant-db';

/**
 * Treasury totals in SQL (W10, docs/handover/10-simulation-report.md): every source's sumMovements must give, per
 * treasury, exactly the sum of its listMovements — the balances screen and the "can this treasury pay?" check use the
 * SQL totals, the statement uses the list. A source whose filters drift apart fails here.
 */
describe('Treasury movement totals (integration, real Postgres)', () => {
  let db: Kysely<TenantDatabase>;
  let registry: TreasuryMovementRegistry;
  let sources: TreasuryMovementSource[];
  let treasuryA: string;
  let treasuryB: string;
  const categories = new Map<string, string>();

  async function createTreasury(opening: string): Promise<string> {
    const s = uniqueSuffix();
    const id = randomUUID();
    await db
      .insertInto('treasuries')
      .values({
        id,
        code: `MT-${s}`,
        kind: 'cash',
        name: `Totals ${s}`,
        currency: 'EGP',
        branch_id: await mainBranchId(db),
        bank_name: null,
        account_number: null,
        iban: null,
        chart_of_account_id: null,
        opening_balance_amount: opening,
        opening_balance_date: null,
        notes: null,
      })
      .execute();
    return id;
  }

  async function category(kind: string): Promise<string> {
    const existing = categories.get(kind);
    if (existing) return existing;
    const id = randomUUID();
    await db.insertInto('treasury_categories').values({ id, kind, name: `Totals ${kind} ${uniqueSuffix()}`, chart_of_account_id: null }).execute();
    categories.set(kind, id);
    return id;
  }

  async function voucher(kind: string, status: string, treasuryId: string, amount: string, toTreasuryId: string | null = null): Promise<void> {
    await db
      .insertInto('treasury_vouchers')
      .values({
        id: randomUUID(),
        voucher_number: `MTV-${uniqueSuffix()}`,
        kind,
        status,
        voucher_date: localIsoDate(),
        treasury_id: treasuryId,
        to_treasury_id: toTreasuryId,
        category_id: kind === 'transfer' ? null : await category(kind),
        amount,
        currency: 'EGP',
        counterparty: null,
        description: null,
        reference: null,
        created_by_user_id: null,
        cancelled_at: null,
        cancel_reason: null,
        branch_id: null,
      })
      .execute();
  }

  function listTotals(movements: { treasuryId: string | null; amountMinor: bigint }[]): Map<string, bigint> {
    const totals = new Map<string, bigint>();
    for (const m of movements) if (m.treasuryId) totals.set(m.treasuryId, (totals.get(m.treasuryId) ?? 0n) + m.amountMinor);
    return totals;
  }

  beforeAll(async () => {
    db = openIntegrationDb();
    registry = new TreasuryMovementRegistry();
    sources = [
      new JournalTreasuryMovements(registry),
      new TreasuryVoucherMovements(registry),
      new SalesTreasuryMovements(registry),
      new PurchasesTreasuryMovements(registry),
      new HrLoanMovements(registry),
      new HrPayrollMovements(registry),
      new CommissionMovements(registry),
      new FleetTreasuryMovements(registry),
      new VanSettlementMovements(registry),
    ];
    registry.register(...sources);
    treasuryA = await createTreasury('100000');
    treasuryB = await createTreasury('0');
    await voucher('income', 'posted', treasuryA, '50000');
    await voucher('expense', 'posted', treasuryA, '20000');
    await voucher('transfer', 'posted', treasuryA, '30000', treasuryB);
    await voucher('income', 'cancelled', treasuryA, '999999');
    await voucher('expense', 'cancelled', treasuryB, '999999');
  });

  afterAll(async () => {
    await db.destroy();
  });

  it('every source sums in SQL exactly what it lists, for every treasury', async () => {
    for (const source of sources) {
      const listed = listTotals(await source.listMovements(db, null));
      const summed = listTotals(await source.sumMovements(db, null));
      for (const id of new Set([...listed.keys(), ...summed.keys()])) {
        expect({ source: source.constructor.name, id, total: summed.get(id) ?? 0n }).toEqual({
          source: source.constructor.name,
          id,
          total: listed.get(id) ?? 0n,
        });
      }
    }
  });

  it('one treasury gives the same totals as all of them', async () => {
    const all = await registry.sums(db, null);
    for (const id of [treasuryA, treasuryB]) {
      const one = await registry.sums(db, id);
      expect([...one.keys()].every((key) => key === id)).toBe(true);
      expect(one.get(id) ?? 0n).toBe(all.get(id) ?? 0n);
    }
    expect(all.get(treasuryA)).toBe(50000n - 20000n - 30000n);
    expect(all.get(treasuryB)).toBe(30000n);
  });

  it('a withdrawal is checked against opening balance + SQL totals', async () => {
    // treasury A: 100000 opening + 0 movements.
    await db.transaction().execute(async (trx) => {
      await expect(registry.assertCanWithdraw(trx, treasuryA, 100000n)).resolves.toBeUndefined();
    });
    await db.transaction().execute(async (trx) => {
      await expect(registry.assertCanWithdraw(trx, treasuryA, 100001n)).rejects.toMatchObject({ code: 'TREASURY.INSUFFICIENT_BALANCE' });
    });
  });
});
