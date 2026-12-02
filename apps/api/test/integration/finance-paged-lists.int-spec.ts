import { randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../src/database/tenant/kysely-client';
import { ChannelSettlementsService } from '../../src/modules/sales/application/services/channel-settlements.service';
import { CommissionSheetsService } from '../../src/modules/sales/application/services/commission-sheets.service';
import { LeavesService } from '../../src/modules/hr/application/leaves.service';
import { LoansService } from '../../src/modules/hr/application/loans.service';
import { AttendanceService } from '../../src/modules/hr/application/attendance.service';
import type { ListScope } from '../../src/shared/list-scope/list-scope';
import { mainBranchId, openIntegrationDb, uniqueSuffix } from './tenant-db';

/**
 * Gap #59 wave 2 (finance / HR): marketplace settlements, commission sheets, leave requests, loans and attendance
 * days page in SQL. The settlements list stopped silently at 500 rows and leave requests at 5,000. Every query is
 * narrowed to this test's rows (its channel / rep / employee / department) — the shared schema holds other suites' rows.
 */
describe('Finance and HR server-paged lists (integration, real Postgres)', () => {
  let db: Kysely<TenantDatabase>;
  let s: string;
  let main: string;
  let otherBranch: string;
  const all: ListScope = { branchIds: null, mainBranchId: null };
  // Only the page / list methods are exercised: they use none of the services' collaborators.
  const settlements = new ChannelSettlementsService(null as never, null as never, null as never, null as never, null as never);
  const sheets = new CommissionSheetsService(null as never, null as never, null as never, null as never);
  const leaves = new LeavesService(null as never, null as never);
  const loans = new LoansService(null as never, null as never, null as never);
  const attendance = new AttendanceService(null as never);

  let channel: string;
  const SETTLEMENTS = 520;
  let rep: string;
  let department: string;
  let employeeA: string;
  let employeeB: string;
  const LEAVES = 5_010;

  beforeAll(async () => {
    db = openIntegrationDb();
    s = uniqueSuffix();
    main = await mainBranchId(db);
    otherBranch = randomUUID();
    await db.insertInto('branches').values({ id: otherBranch, name: `FB ${s}`, code: `FB-${s}`, address: null, is_active: true, custom_fields: '{}' }).execute();

    // ── marketplace settlements: 520 on one channel, every 4th on the other branch, every 5th a draft, every 13th cancelled.
    channel = randomUUID();
    await db.insertInto('sales_channels').values({ id: channel, code: `FC-${s}`, name: `منصة ${s}`, kind: 'direct', customer_id: null, treasury_id: null, warehouse_id: null, notes: null }).execute();
    const settlementRows = Array.from({ length: SETTLEMENTS }, (_, i) => {
      const day = new Date(Date.UTC(2026, 10, 30));
      day.setUTCDate(day.getUTCDate() - (i % 300));
      return {
        id: randomUUID(),
        settlement_number: `FS-${s}-${String(i).padStart(4, '0')}`,
        sales_channel_id: channel,
        status: i % 13 === 0 ? 'cancelled' : i % 5 === 0 ? 'draft' : 'posted',
        statement_date: day.toISOString().slice(0, 10),
        period_from: null,
        period_to: null,
        statement_reference: i === 9 ? `REF-${s}` : null,
        currency: 'EGP',
        payment_received_id: null,
        notes: null,
        created_by_user_id: null,
        posted_at: null,
        branch_id: i % 4 === 0 ? otherBranch : main,
      };
    });
    for (let i = 0; i < settlementRows.length; i += 500) await db.insertInto('channel_settlements').values(settlementRows.slice(i, i + 500)).execute();
    // Each settlement: an order of 100.00, a refund of 10.00 and a fee of 5.00 → net 85.00.
    const lines = settlementRows.flatMap((row) =>
      (['order', 'refund', 'fee'] as const).map((kind, n) => ({
        id: randomUUID(),
        channel_settlement_id: row.id,
        line_number: n + 1,
        kind,
        external_reference: null,
        description: null,
        amount: kind === 'order' ? '10000' : kind === 'refund' ? '1000' : '500',
        sales_invoice_id: null,
        category_id: null,
      })),
    );
    for (let i = 0; i < lines.length; i += 500) await db.insertInto('channel_settlement_lines').values(lines.slice(i, i + 500)).execute();

    // ── HR: one department, two employees.
    department = randomUUID();
    await db.insertInto('hr_departments').values({ id: department, name: `إدارة ${s}`, parent_id: null, manager_id: null }).execute();
    const employee = async (name: string) => {
      const id = randomUUID();
      await db
        .insertInto('employees')
        .values({
          id,
          code: `FE-${uniqueSuffix()}`,
          full_name: name,
          national_id: null,
          national_id_expiry: null,
          gender: null,
          birth_date: null,
          phone: null,
          email: null,
          address: null,
          emergency_contact_name: null,
          emergency_contact_phone: null,
          branch_id: main,
          department_id: department,
          job_title_id: null,
          manager_id: null,
          user_id: null,
          hire_date: '2020-01-01',
          termination_date: null,
          termination_reason: null,
          bank_name: null,
          bank_account: null,
          notes: null,
        })
        .execute();
      return id;
    };
    employeeA = await employee(`أحمد ${s}`);
    employeeB = await employee(`سارة ${s}`);

    // Leave requests: 5,010 for employee A (one a day, all in 2026), every 7th approved; 3 for employee B.
    const leaveType = randomUUID();
    await db.insertInto('hr_leave_types').values({ id: leaveType, name: `اعتيادي ${s}`, annual_days: null, parent_type_id: null }).execute();
    const leaveRows = Array.from({ length: LEAVES + 3 }, (_, i) => {
      const day = new Date(Date.UTC(2026, 0, 1));
      day.setUTCDate(day.getUTCDate() + (i % 365));
      const date = day.toISOString().slice(0, 10);
      return {
        id: randomUUID(),
        number: `FL-${s}-${String(i).padStart(5, '0')}`,
        employee_id: i < LEAVES ? employeeA : employeeB,
        leave_type_id: leaveType,
        start_date: date,
        end_date: date,
        days: '1',
        reason: null,
        status: i % 7 === 0 ? 'approved' : 'pending',
        decided_by: null,
        decided_at: null,
        decision_note: null,
        created_by: null,
      };
    });
    for (let i = 0; i < leaveRows.length; i += 1000) await db.insertInto('hr_leave_requests').values(leaveRows.slice(i, i + 1000)).execute();

    // Loans: A pending 1,000.00, A active 600.00 (200.00 repaid), B rejected 500.00.
    const treasury = randomUUID();
    await db.insertInto('treasuries').values({ id: treasury, code: `FT-${s}`, name: `خزينة ${s}`, currency: 'EGP', branch_id: main, bank_name: null, account_number: null, iban: null, chart_of_account_id: null, opening_balance_date: null, notes: null }).execute();
    const loan = async (employeeId: string, amount: string, status: string, paid = '0') => {
      const id = randomUUID();
      const active = status === 'active';
      await db
        .insertInto('hr_loans')
        .values({ id, number: `FLN-${uniqueSuffix()}`, employee_id: employeeId, amount_minor: amount, currency: 'EGP', first_month: '2026-11-01', reason: null, status, decided_by: null, decided_at: null, decision_note: null, treasury_id: active ? treasury : null, disbursed_on: active ? '2026-10-15' : null, disbursed_by: null, created_by: null, void_date: null, void_reason: null, voided_at: null, voided_by: null })
        .execute();
      await db.insertInto('hr_loan_installments').values({ id: randomUUID(), loan_id: id, sequence: 1, due_month: '2026-11-01', amount_minor: amount, paid_minor: paid }).execute();
    };
    await loan(employeeA, '100000', 'pending');
    await loan(employeeA, '60000', 'active', '20000');
    await loan(employeeB, '50000', 'rejected');

    // Attendance 2091-03-01…10: A present every day (late on the 1st–3rd), B absent on odd days, present on even.
    const days = Array.from({ length: 10 }, (_, i) => `2091-03-${String(i + 1).padStart(2, '0')}`);
    await db
      .insertInto('hr_attendance_days')
      .values([
        ...days.map((d, i) => ({ id: randomUUID(), employee_id: employeeA, work_date: d, status: 'present', check_in_minute: 540, check_out_minute: 1020, late_minutes: i < 3 ? 15 : 0, note: null })),
        ...days.map((d, i) => ({ id: randomUUID(), employee_id: employeeB, work_date: d, status: i % 2 === 0 ? 'absent' : 'present', check_in_minute: null, check_out_minute: null, note: null })),
      ])
      .execute();

    // ── commission sheets of one rep: a draft (300.00, 100.00 of it paid), an approved one (200.00), two voided (50.00 each).
    rep = randomUUID();
    await db.insertInto('sales_reps').values({ id: rep, code: `FR-${s}`, name: `مندوب ${s}`, phone: null, user_id: null }).execute();
    // One line per rep on a sheet: the draft's paid line is a second rep's.
    const rep2 = randomUUID();
    await db.insertInto('sales_reps').values({ id: rep2, code: `FR2-${s}`, name: `مندوب ٢ ${s}`, phone: null, user_id: null }).execute();
    const year = 2050 + Math.floor(Math.random() * 40);
    const sheet = async (month: string, status: string, commission: string, settled = false) => {
      const id = randomUUID();
      await db.insertInto('commission_sheets').values({ id, number: `FCS-${uniqueSuffix()}`, month, status, currency: 'EGP', notes: null, approved_by: null, approved_at: null, void_date: null, void_reason: null, voided_by: null, voided_at: null, created_by: null }).execute();
      let paymentId: string | null = null;
      if (settled) {
        paymentId = randomUUID();
        await db.insertInto('commission_payments').values({ id: paymentId, number: `FCP-${uniqueSuffix()}`, sheet_id: id, treasury_id: treasury, paid_on: '2026-11-30', amount_minor: '10000', currency: 'EGP', line_ids: [], created_by: null }).execute();
      }
      const line = (minor: string, payment: string | null, salesRepId = rep) => ({
        id: randomUUID(),
        sheet_id: id,
        sales_rep_id: salesRepId,
        employee_id: null,
        plan_id: null,
        plan_name: 'خطة',
        basis: 'invoiced',
        kind: 'fixed',
        base_minor: '0',
        target_minor: null,
        achievement_percent: null,
        rate: '1',
        computed_minor: minor,
        adjustment_note: null,
        commission_minor: minor,
        settlement: 'treasury',
        payment_id: payment,
      });
      await db
        .insertInto('commission_sheet_lines')
        .values(settled ? [line('10000', paymentId, rep2), line(String(BigInt(commission) - 10000n), null)] : [line(commission, null)])
        .execute();
    };
    await sheet(`${year}-01-01`, 'draft', '30000', true);
    await sheet(`${year}-02-01`, 'approved', '20000');
    await sheet(`${year}-03-01`, 'voided', '5000');
    await sheet(`${year}-04-01`, 'voided', '5000');
  });

  afterAll(async () => {
    await db.destroy();
  });

  describe('marketplace settlements', () => {
    it('pages past the old 500-row cap with counts per status and the net payout totalled', async () => {
      const page = await settlements.page(db, { channelId: channel }, all, { limit: 50, offset: 500 });
      expect(page.total).toBe(SETTLEMENTS);
      expect(page.rows).toHaveLength(SETTLEMENTS - 500);
      const cancelled = Array.from({ length: SETTLEMENTS }, (_, i) => i).filter((i) => i % 13 === 0).length;
      const drafts = Array.from({ length: SETTLEMENTS }, (_, i) => i).filter((i) => i % 13 !== 0 && i % 5 === 0).length;
      expect(page.statusCounts).toEqual({ all: SETTLEMENTS, cancelled, draft: drafts, posted: SETTLEMENTS - cancelled - drafts });
      // Cancelled ones count 0; every other one nets 85.00.
      expect(page.totals).toEqual([{ currency: 'EGP', count: SETTLEMENTS, totalMinorUnits: String((SETTLEMENTS - cancelled) * 8_500), outstandingMinorUnits: '0' }]);
      const row = page.rows[0]!;
      expect(row.ordersTotal.amountMinorUnits).toBe('10000');
      expect(row.netPayout.amountMinorUnits).toBe('8500');
      expect(row.salesChannelName).toBe(`منصة ${s}`);
      // The plain list has no cap either.
      expect(await settlements.list(db, channel)).toHaveLength(SETTLEMENTS);
    });

    it('filters by status, date and search, newest statement first', async () => {
      const drafts = await settlements.page(db, { channelId: channel, status: 'draft' }, all, { limit: 200, offset: 0 });
      expect(drafts.rows.every((r) => r.status === 'draft')).toBe(true);
      expect(drafts.rows.map((r) => r.statementDate)).toEqual([...drafts.rows.map((r) => r.statementDate)].sort().reverse());
      const day = await settlements.page(db, { channelId: channel, fromDate: '2026-11-30', toDate: '2026-11-30' }, all, { limit: 50, offset: 0 });
      expect(day.rows.every((r) => r.statementDate === '2026-11-30')).toBe(true);
      expect(day.total).toBe(2); // i = 0 and i = 300
      const found = await settlements.page(db, { channelId: channel, q: `ref-${s}` }, all, { limit: 50, offset: 0 });
      expect(found.rows.map((r) => r.settlementNumber)).toEqual([`FS-${s}-0009`]);
    });

    it("keeps a branch-limited user to his branches' settlements, in SQL", async () => {
      const page = await settlements.page(db, { channelId: channel }, { branchIds: [otherBranch], mainBranchId: main }, { limit: 200, offset: 0 });
      expect(page.total).toBe(SETTLEMENTS / 4);
      const mainOnly = await settlements.page(db, { channelId: channel, branchId: main }, all, { limit: 1, offset: 0 });
      expect(mainOnly.total).toBe(SETTLEMENTS - SETTLEMENTS / 4);
    });
  });

  describe('commission sheets', () => {
    it("pages a rep's sheets with counts per status and the commission / unsettled totals", async () => {
      const page = await sheets.page(db, { salesRepId: rep }, all, { limit: 50, offset: 0 });
      expect(page.total).toBe(4);
      expect(page.statusCounts).toEqual({ all: 4, draft: 1, approved: 1, voided: 2 });
      // Voided sheets count 0: 300.00 + 200.00, of which 100.00 paid.
      expect(page.totals).toEqual([{ currency: 'EGP', count: 4, totalMinorUnits: '50000', outstandingMinorUnits: '40000' }]);
      expect(page.rows.map((r) => r.month)).toEqual([...page.rows.map((r) => r.month)].sort().reverse());
      const draft = page.rows.find((r) => r.status === 'draft')!;
      expect(draft).toMatchObject({ repCount: 2, totalMinorUnits: '30000', settledMinorUnits: '10000' });
      const approved = await sheets.page(db, { salesRepId: rep, status: 'approved' }, all, { limit: 50, offset: 0 });
      expect(approved.rows.map((r) => r.totalMinorUnits)).toEqual(['20000']);
      expect(approved.statusCounts.all).toBe(4);
      const month = draft.month;
      const searched = await sheets.page(db, { salesRepId: rep, q: month }, all, { limit: 50, offset: 0 });
      expect(searched.rows.map((r) => r.id)).toEqual([draft.id]);
      const ranged = await sheets.page(db, { salesRepId: rep, fromDate: `${month.slice(0, 4)}-02-01`, toDate: `${month.slice(0, 4)}-03-31` }, all, { limit: 50, offset: 0 });
      expect(ranged.total).toBe(2);
    });

    it('lists nothing for a rep with no lines', async () => {
      const page = await sheets.page(db, { salesRepId: randomUUID() }, all, { limit: 50, offset: 0 });
      expect(page.total).toBe(0);
    });
  });

  describe('HR', () => {
    it('pages leave requests past the old 5,000-row cap, with status counts and the employee / department filters', async () => {
      const page = await leaves.pageRequests(db, { employeeId: employeeA }, all, { limit: 50, offset: 5_000 });
      expect(page.total).toBe(LEAVES);
      expect(page.rows).toHaveLength(LEAVES - 5_000);
      const approved = Array.from({ length: LEAVES }, (_, i) => i).filter((i) => i % 7 === 0).length;
      expect(page.statusCounts).toEqual({ all: LEAVES, approved, pending: LEAVES - approved });
      expect(await leaves.listRequests(db, { employeeId: employeeA })).toHaveLength(LEAVES);

      const dept = await leaves.pageRequests(db, { departmentId: department, status: 'approved' }, all, { limit: 50, offset: 0 });
      expect(dept.total).toBe(approved + 1); // B's first request (i = 5,012 → 5012 % 7 = 0) is approved too
      expect(dept.statusCounts.all).toBe(LEAVES + 3);
      const b = await leaves.pageRequests(db, { departmentId: department, q: `سارة ${s}` }, all, { limit: 50, offset: 0 });
      expect(b.total).toBe(3);
      expect(b.rows[0]).toMatchObject({ employeeId: employeeB, employeeName: `سارة ${s}`, leaveTypeName: `اعتيادي ${s}` });
      const jan = await leaves.pageRequests(db, { employeeId: employeeA, fromDate: '2026-01-01', toDate: '2026-01-02' }, all, { limit: 200, offset: 0 });
      expect(jan.rows.every((r) => r.startDate <= '2026-01-02' && r.endDate >= '2026-01-01')).toBe(true);
    });

    it('pages loans with the open tab and the lent / still-owed totals', async () => {
      const page = await loans.page(db, { departmentId: department }, all, { limit: 50, offset: 0 });
      expect(page.total).toBe(3);
      expect(page.statusCounts).toEqual({ all: 3, pending: 1, active: 1, rejected: 1, open: 2 });
      // The rejected loan counts 0: 1,000.00 + 600.00 lent, 1,000.00 + 400.00 still owed.
      expect(page.totals).toEqual([{ currency: 'EGP', count: 3, totalMinorUnits: '160000', outstandingMinorUnits: '140000' }]);
      const open = await loans.page(db, { departmentId: department, open: 'true' }, all, { limit: 50, offset: 0 });
      expect(open.rows.map((l) => l.status).sort()).toEqual(['active', 'pending']);
      const active = open.rows.find((l) => l.status === 'active')!;
      expect(active).toMatchObject({ remainingMinorUnits: '40000', installmentCount: 1, firstMonth: '2026-11' });
      const b = await loans.page(db, { employeeId: employeeB }, all, { limit: 50, offset: 0 });
      expect(b.rows.map((l) => l.status)).toEqual(['rejected']);
    });

    it('pages attendance days with counts per status, exceptions only and the employee search', async () => {
      const period = { from: '2091-03-01', to: '2091-03-10', departmentId: department };
      const page = await attendance.page(db, period, all, { limit: 5, offset: 0 });
      expect(page.total).toBe(20);
      expect(page.rows).toHaveLength(5);
      expect(page.statusCounts).toEqual({ all: 20, present: 15, absent: 5 });
      expect(page.rows[0]!.workDate).toBe('2091-03-10');
      const exceptions = await attendance.page(db, { ...period, exceptionsOnly: 'true' }, all, { limit: 50, offset: 0 });
      expect(exceptions.total).toBe(8); // B's 5 absences + A's 3 late days
      const absent = await attendance.page(db, { ...period, status: 'absent' }, all, { limit: 50, offset: 0 });
      expect(absent.rows.every((d) => d.employeeId === employeeB && d.status === 'absent')).toBe(true);
      const a = await attendance.page(db, { ...period, q: `أحمد ${s}` }, all, { limit: 50, offset: 0 });
      expect(a.total).toBe(10);
      expect(await attendance.list(db, period)).toHaveLength(20);
    });
  });
});
