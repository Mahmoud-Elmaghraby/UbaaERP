import { randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../src/database/tenant/kysely-client';
import { AppSettingsRepository } from '../../src/shared/app-settings/app-settings.repository';
import { NumberingSequencesService } from '../../src/modules/settings/application/services/numbering-sequences.service';
import { KyselyNumberingSequenceRepository } from '../../src/modules/settings/infrastructure/persistence/kysely-numbering-sequence.repository';
import { OutboxWriterService } from '../../src/shared/outbox/application/services/outbox-writer.service';
import { KyselyOutboxEventRepository } from '../../src/shared/outbox/infrastructure/persistence/kysely-outbox-event.repository';
import { TreasuryMovementRegistry } from '../../src/shared/treasury/treasury-movements';
import { EmployeesService } from '../../src/modules/hr/application/employees.service';
import { EmployeeSalariesService } from '../../src/modules/hr/application/employee-salaries.service';
import { LoansService } from '../../src/modules/hr/application/loans.service';
import { PayrollService } from '../../src/modules/hr/application/payroll.service';
import type { FeatureAvailabilityService } from '../../src/shared/plans/feature-availability.service';
import { HrPayrollMovements } from '../../src/modules/hr/infrastructure/hr-payroll-movements';
import { HrLoanMovements } from '../../src/modules/hr/infrastructure/hr-loan-movements';
import { backfillSettlements } from '../../src/database/tenant/migrations/0145_hr_reversals';
import { mainBranchId, openIntegrationDb, uniqueSuffix } from './tenant-db';

/** Gap #17 / #18 (migration 0145): undoing salary payments, payroll runs, loan payouts and repayments. */
describe('HR reversals (integration, real Postgres)', () => {
  let db: Kysely<TenantDatabase>;
  const s = uniqueSuffix();
  const settings = new AppSettingsRepository();
  const registry = new TreasuryMovementRegistry();
  const outbox = new OutboxWriterService(new KyselyOutboxEventRepository());
  let employees: EmployeesService;
  let loans: LoansService;
  let payroll: PayrollService;
  const salaries = new EmployeeSalariesService();
  const approver = '00000000-0000-0000-0000-0000000000c3';
  const ctx = { schema: 'test', userId: approver };
  let currency = 'EGP';
  let box: string;

  beforeAll(async () => {
    db = openIntegrationDb();
    const numbering = new NumberingSequencesService(new KyselyNumberingSequenceRepository());
    employees = new EmployeesService(numbering);
    loans = new LoansService(numbering, outbox, registry);
    const features = { isEnabled: async () => false } as unknown as FeatureAvailabilityService;
    payroll = new PayrollService(numbering, settings, outbox, registry, features);
    new HrPayrollMovements(registry).onModuleInit();
    new HrLoanMovements(registry).onModuleInit();
    const role = await db.selectFrom('roles').select('id').executeTakeFirstOrThrow();
    await db
      .insertInto('users')
      .values({ id: approver, email: `rev-${s}@x.test`, full_name: `HR ${s}`, password_hash: 'x', role_id: role.id, is_active: true } as never)
      .onConflict((oc) => oc.column('id').doNothing())
      .execute();
    currency = (await db.selectFrom('tenant_settings').select('currency_code').executeTakeFirst())?.currency_code ?? 'EGP';
    box = randomUUID();
    await db
      .insertInto('treasuries')
      .values({
        id: box,
        code: `RV-${s}`,
        name: `Box ${s}`,
        kind: 'cash',
        bank_name: null,
        account_number: null,
        iban: null,
        currency,
        chart_of_account_id: null,
        opening_balance_amount: '5000000',
        opening_balance_date: '2025-01-01',
        notes: null,
        branch_id: await mainBranchId(db),
      })
      .execute();
  });

  afterAll(async () => {
    await db.destroy();
  });

  /** An untracked employee (no attendance needed) in a department of their own, basic 6,000. */
  async function employee(name: string): Promise<{ id: string; departmentId: string }> {
    const dep = await db.insertInto('hr_departments').values({ id: randomUUID(), name: `${name} ${s}` }).returning('id').executeTakeFirstOrThrow();
    const e = await employees.create(db, { fullName: `${name} ${s}`, departmentId: dep.id, hireDate: '2025-01-01', employmentType: 'full_time', paymentMethod: 'cash' });
    await db.updateTable('employees').set({ attendance_tracked: false }).where('id', '=', e.id).execute();
    await salaries.create(db, e.id, { effectiveFrom: '2025-01-01', basicMinorUnits: '600000', lines: [] }, null);
    return { id: e.id, departmentId: dep.id };
  }

  async function paidLoan(employeeId: string, amount: string, count: number, firstMonth: string, date: string) {
    const loan = await loans.create(db, { employeeId, amountMinorUnits: amount, installmentCount: count, firstMonth }, null);
    await loans.approve(db, loan.id, {}, approver);
    return loans.disburse(db, loan.id, { treasuryId: box, date }, ctx);
  }

  const settlementsOf = (lineIds: string[]) =>
    db.selectFrom('hr_loan_settlements').select(['installment_id', 'amount_minor']).where('payroll_line_id', 'in', lineIds).execute();

  it('voids a salary payment, reverses the run and re-posts its corrected draft', async () => {
    const e = await employee('عكس');
    const loan = await paidLoan(e.id, '200000', 2, '2026-01', '2025-12-15');
    await loans.createAdjustments(db, { employeeIds: [e.id], kind: 'bonus', month: '2026-01', amountMinorUnits: '30000', reason: 'هدف' }, null);

    const run = await payroll.create(db, { month: '2026-01', departmentId: e.departmentId }, null);
    const line = run.lines[0]!;
    await payroll.updateLine(db, run.id, line.id, { manualAdjustmentMinorUnits: '-500', manualAdjustmentNote: 'كسر' });
    const posted = await payroll.post(db, run.id, ctx);
    const net = posted.lines[0]!.netMinorUnits;
    expect(net).toBe(String(600000 + 30000 - 100000 - 500));
    expect(await settlementsOf([line.id])).toEqual([{ installment_id: (await loans.get(db, loan.id)).installments[0]!.id, amount_minor: '100000' }]);

    // #18: a bonus for a posted month would never be paid
    await expect(
      loans.createAdjustments(db, { employeeIds: [e.id], kind: 'bonus', month: '2026-01', amountMinorUnits: '1000', reason: 'متأخر' }, null),
    ).rejects.toMatchObject({ code: 'HR_PAY_ADJUSTMENT.MONTH_POSTED' });

    const paid = await payroll.pay(db, run.id, { treasuryId: box, date: '2026-02-01' }, ctx);
    expect(paid.status).toBe('paid');
    await expect(payroll.reverse(db, run.id, { reason: 'خطأ في المرتب' }, ctx)).rejects.toMatchObject({ code: 'HR_PAYROLL.WRONG_STATUS' });

    // void the payment: the line is unpaid again and the money is back in the box
    const payment = paid.payments[0]!;
    await expect(payroll.voidPayment(db, run.id, payment.id, { reason: 'رجع', date: '2026-01-15' }, ctx)).rejects.toMatchObject({
      code: 'HR_PAYROLL.VOID_BEFORE_PAYMENT',
    });
    const unpaid = await payroll.voidPayment(db, run.id, payment.id, { reason: 'رجع', date: '2026-02-02' }, ctx);
    expect(unpaid).toMatchObject({ status: 'posted', paidMinorUnits: '0' });
    expect(unpaid.lines[0]!.paid).toBe(false);
    expect(unpaid.payments[0]).toMatchObject({ status: 'voided', voidDate: '2026-02-02', voidReason: 'رجع' });
    const moves = (await registry.list(db, box)).filter((m) => m.documentId === payment.id);
    expect(moves.map((m) => [m.kind, m.amountMinor])).toEqual([
      ['payroll', -BigInt(net)],
      ['payroll_void', BigInt(net)],
    ]);
    await expect(payroll.voidPayment(db, run.id, payment.id, { reason: 'مرة تانية' }, ctx)).rejects.toMatchObject({ code: 'HR_PAYROLL.WRONG_STATUS' });

    // reverse: never before the month end it was booked on
    await expect(payroll.reverse(db, run.id, { reason: 'خطأ', date: '2026-01-20' }, ctx)).rejects.toMatchObject({ code: 'HR_PAYROLL.REVERSE_BEFORE_POSTING' });
    const reversed = await payroll.reverse(db, run.id, { reason: 'خطأ في المرتب' }, ctx);
    expect(reversed).toMatchObject({ status: 'reversed', reversalDate: '2026-01-31', reversalReason: 'خطأ في المرتب', reversedByName: `HR ${s}` });
    expect(reversed.replacedByRun).not.toBeNull();
    expect(await settlementsOf([line.id])).toEqual([]);
    expect((await loans.get(db, loan.id)).installments.map((i) => i.status)).toEqual(['due', 'due']);
    expect((await loans.listAdjustments(db, { month: '2026-01', employeeId: e.id })).every((a) => !a.settled)).toBe(true);
    // the month's salary history is open again
    await expect(salaries.create(db, e.id, { effectiveFrom: '2026-01-20', basicMinorUnits: '600000', lines: [] }, null)).resolves.toBeDefined();

    // the corrected draft: same scope, HR's hand adjustment carried over, the loan and bonus back in
    const draft = await payroll.get(db, reversed.replacedByRun!.id);
    expect(draft).toMatchObject({ status: 'draft', month: '2026-01', departmentId: e.departmentId, replacesRun: { id: run.id, number: run.number } });
    expect(draft.lines[0]).toMatchObject({ employeeId: e.id, manualAdjustmentMinorUnits: '-500', loanMinorUnits: '100000', bonusesMinorUnits: '30000', netMinorUnits: net });
    await expect(payroll.create(db, { month: '2026-01', departmentId: e.departmentId }, null)).rejects.toMatchObject({ code: 'HR_PAYROLL.NO_EMPLOYEES' });

    const reposted = await payroll.post(db, draft.id, ctx);
    expect(reposted.status).toBe('posted');
    expect((await loans.get(db, loan.id)).installments.map((i) => i.status)).toEqual(['paid', 'due']);
    expect(await settlementsOf([draft.lines[0]!.id])).toHaveLength(1);

    const events = (await db.selectFrom('outbox_events').select(['event_type', 'payload']).where('event_type', 'like', 'hr.payroll.%').execute()).filter((x) =>
      [run.id, payment.id].includes((x.payload as { entityId: string }).entityId),
    );
    expect(events.map((x) => x.event_type).sort()).toEqual(['hr.payroll.paid', 'hr.payroll.payment_voided', 'hr.payroll.posted', 'hr.payroll.reversed']);
    const reversedMeta = (events.find((x) => x.event_type === 'hr.payroll.reversed')!.payload as { metadata: Record<string, string> }).metadata;
    expect(reversedMeta).toMatchObject({ reversalDate: '2026-01-31', replacementRunId: draft.id, expenseMinorUnits: String(BigInt(net) + 100000n) });
  });

  it('#18: refuses to post a stale draft and keeps the new figures for review', async () => {
    const e = await employee('مسودة');
    const run = await payroll.create(db, { month: '2026-02', departmentId: e.departmentId }, null);
    expect(run.lines[0]!.bonusesMinorUnits).toBe('0');
    await loans.createAdjustments(db, { employeeIds: [e.id], kind: 'bonus', month: '2026-02', amountMinorUnits: '25000', reason: 'بعد الحساب' }, null);

    await expect(payroll.post(db, run.id, ctx)).rejects.toMatchObject({ code: 'HR_PAYROLL.STALE' });
    const reviewed = await payroll.get(db, run.id);
    expect(reviewed).toMatchObject({ status: 'draft' });
    expect(reviewed.lines[0]!.bonusesMinorUnits).toBe('25000');

    const posted = await payroll.post(db, run.id, ctx);
    expect(posted.status).toBe('posted');
    expect((await loans.listAdjustments(db, { month: '2026-02', employeeId: e.id })).every((a) => a.settled)).toBe(true);
  });

  it('voids cash repayments and loan payouts, in that order', async () => {
    const e = await employee('سلفة');
    const loan = await paidLoan(e.id, '90000', 3, '2026-03', '2026-02-10');
    const repaid = await loans.repay(db, loan.id, { treasuryId: box, date: '2026-02-20', amountMinorUnits: '40000' }, ctx);
    expect(repaid.installments.map((i) => i.paidMinorUnits)).toEqual(['30000', '10000', '0']);

    await expect(loans.voidLoan(db, loan.id, { reason: 'خطأ' }, ctx)).rejects.toMatchObject({ code: 'HR_LOAN.VOID_HAS_REPAYMENTS' });
    const repayment = repaid.repayments[0]!;
    await expect(loans.voidRepayment(db, loan.id, repayment.id, { reason: 'خطأ', date: '2026-02-19' }, ctx)).rejects.toMatchObject({
      code: 'HR_LOAN.VOID_BEFORE_REPAYMENT',
    });
    const reopened = await loans.voidRepayment(db, loan.id, repayment.id, { reason: 'شيك مرتد', date: '2026-02-21' }, ctx);
    expect(reopened.installments.map((i) => i.paidMinorUnits)).toEqual(['0', '0', '0']);
    expect(reopened.repayments[0]).toMatchObject({ status: 'voided', voidDate: '2026-02-21', voidReason: 'شيك مرتد' });
    expect(reopened.remainingMinorUnits).toBe('90000');

    const voided = await loans.voidLoan(db, loan.id, { reason: 'اتصرفت بالغلط', date: '2026-02-22' }, ctx);
    expect(voided).toMatchObject({ status: 'voided', voidDate: '2026-02-22', voidReason: 'اتصرفت بالغلط' });
    const moves = (await registry.list(db, box)).filter((m) => m.documentId === loan.id || m.documentId === repayment.id);
    expect(moves.map((m) => [m.kind, m.amountMinor]).sort()).toEqual(
      [
        ['employee_loan', -90000n],
        ['employee_loan_repayment', 40000n],
        ['employee_loan_repayment_void', -40000n],
        ['employee_loan_void', 90000n],
      ].sort(),
    );
    // nothing is due from a voided loan
    const run = await payroll.create(db, { month: '2026-03', departmentId: e.departmentId }, null);
    expect(run.lines[0]!.loanMinorUnits).toBe('0');
    await payroll.deleteDraft(db, run.id);

    const events = (await db.selectFrom('outbox_events').select(['event_type', 'payload']).where('event_type', 'like', 'hr.loan.%').execute()).filter((x) =>
      [loan.id, repayment.id].includes((x.payload as { entityId: string }).entityId),
    );
    expect(events.map((x) => x.event_type).sort()).toEqual(['hr.loan.disbursed', 'hr.loan.repaid', 'hr.loan.repayment_voided', 'hr.loan.voided']);
  });

  it('reopens a closed loan when its last repayment is voided', async () => {
    const e = await employee('قفل');
    const loan = await paidLoan(e.id, '50000', 1, '2026-03', '2026-02-10');
    const closed = await loans.repay(db, loan.id, { treasuryId: box, date: '2026-02-11', amountMinorUnits: '50000' }, ctx);
    expect(closed.status).toBe('closed');
    const active = await loans.voidRepayment(db, loan.id, closed.repayments[0]!.id, { reason: 'خطأ' }, ctx);
    expect(active).toMatchObject({ status: 'active', remainingMinorUnits: '50000' });
  });

  it('replays existing payments into the settlement trace the same way they were allocated', async () => {
    const e = await employee('تتبع');
    const first = await paidLoan(e.id, '60000', 2, '2026-04', '2026-03-01');
    const second = await paidLoan(e.id, '20000', 1, '2026-04', '2026-03-02');
    await loans.repay(db, first.id, { treasuryId: box, date: '2026-03-10', amountMinorUnits: '10000' }, ctx);
    const run = await payroll.create(db, { month: '2026-04', departmentId: e.departmentId }, null);
    await payroll.post(db, run.id, ctx);

    const installmentIds = (
      await db
        .selectFrom('hr_loan_installments')
        .select('id')
        .where('loan_id', 'in', [first.id, second.id])
        .execute()
    ).map((i) => i.id);
    const traced = () =>
      db
        .selectFrom('hr_loan_settlements')
        .select(['installment_id', 'amount_minor', 'payroll_line_id', 'repayment_id'])
        .where('installment_id', 'in', installmentIds)
        .orderBy('installment_id')
        .orderBy('amount_minor')
        .execute();
    const live = await traced();
    expect(live.length).toBeGreaterThanOrEqual(3);

    await db.deleteFrom('hr_loan_settlements').where('installment_id', 'in', installmentIds).execute();
    await backfillSettlements(db, [e.id]);
    expect(await traced()).toEqual(live);
  });
});
