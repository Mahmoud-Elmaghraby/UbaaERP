import { randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { allocatePayment } from '../domain/loan';

/**
 * Who paid which installment (migration 0145). Payroll deductions and cash repayments pay
 * installments through here, so a reversed run or a voided repayment gives back exactly what it
 * paid — never "the latest installments" by guesswork.
 */
type Source = { payrollLineId: string } | { repaymentId: string };

/** Pays the given installments (in the order given) up to `amount`, recording the source of every part. */
async function settle(
  trx: Kysely<TenantDatabase>,
  installments: { id: string; amount_minor: string; paid_minor: string }[],
  amount: bigint,
  source: Source,
): Promise<bigint> {
  const allocation = allocatePayment(
    installments.map((i) => ({ id: i.id, amount: BigInt(i.amount_minor), paid: BigInt(i.paid_minor) })),
    amount,
  );
  let given = 0n;
  for (const a of allocation) {
    await trx
      .updateTable('hr_loan_installments')
      .set((eb) => ({ paid_minor: sql`${eb.ref('paid_minor')} + ${a.add.toString()}::bigint` }))
      .where('id', '=', a.id)
      .execute();
    await trx
      .insertInto('hr_loan_settlements')
      .values({
        id: randomUUID(),
        installment_id: a.id,
        amount_minor: a.add.toString(),
        payroll_line_id: 'payrollLineId' in source ? source.payrollLineId : null,
        repayment_id: 'repaymentId' in source ? source.repaymentId : null,
      })
      .execute();
    given += a.add;
  }
  return given;
}

/** A payroll deduction: the employee's open installments due up to the month, oldest first. */
export async function settleFromPayroll(
  trx: Kysely<TenantDatabase>,
  line: { id: string; employee_id: string },
  month: string,
  amount: bigint,
): Promise<void> {
  if (amount <= 0n) return;
  const installments = await trx
    .selectFrom('hr_loan_installments as i')
    .innerJoin('hr_loans as l', 'l.id', 'i.loan_id')
    .select(['i.id', 'i.loan_id', 'i.amount_minor', 'i.paid_minor'])
    .where('l.employee_id', '=', line.employee_id)
    .where('l.status', '=', 'active')
    .where('i.due_month', '<=', month)
    .whereRef('i.paid_minor', '<', 'i.amount_minor')
    .orderBy('i.due_month')
    .orderBy('i.sequence')
    .forUpdate()
    .execute();
  await settle(trx, installments, amount, { payrollLineId: line.id });
  for (const loanId of new Set(installments.map((i) => i.loan_id))) await closeIfRepaid(trx, loanId);
}

/** Cash paid back: the loan's open installments by sequence. */
export async function settleFromRepayment(trx: Kysely<TenantDatabase>, loanId: string, repaymentId: string, amount: bigint): Promise<void> {
  const installments = await trx
    .selectFrom('hr_loan_installments')
    .select(['id', 'amount_minor', 'paid_minor'])
    .where('loan_id', '=', loanId)
    .orderBy('sequence')
    .forUpdate()
    .execute();
  await settle(trx, installments, amount, { repaymentId });
  await closeIfRepaid(trx, loanId);
}

/**
 * Gives back what payroll lines or a repayment paid: the installments reopen by exactly those
 * amounts, the trace rows go, and a closed loan that owes again becomes active.
 */
export async function unsettle(trx: Kysely<TenantDatabase>, source: { payrollLineIds: string[] } | { repaymentId: string }): Promise<void> {
  let q = trx
    .selectFrom('hr_loan_settlements as s')
    .innerJoin('hr_loan_installments as i', 'i.id', 's.installment_id')
    .select(['s.id', 's.installment_id', 's.amount_minor', 'i.loan_id']);
  if ('payrollLineIds' in source) {
    if (source.payrollLineIds.length === 0) return;
    q = q.where('s.payroll_line_id', 'in', source.payrollLineIds);
  } else {
    q = q.where('s.repayment_id', '=', source.repaymentId);
  }
  const rows = await q.forUpdate().execute();
  for (const row of rows) {
    await trx
      .updateTable('hr_loan_installments')
      .set((eb) => ({ paid_minor: sql`${eb.ref('paid_minor')} - ${row.amount_minor}::bigint` }))
      .where('id', '=', row.installment_id)
      .execute();
  }
  if (rows.length) await trx.deleteFrom('hr_loan_settlements').where('id', 'in', rows.map((r) => r.id)).execute();
  for (const loanId of new Set(rows.map((r) => r.loan_id))) {
    const open = await trx
      .selectFrom('hr_loan_installments')
      .select('id')
      .where('loan_id', '=', loanId)
      .whereRef('paid_minor', '<', 'amount_minor')
      .executeTakeFirst();
    if (open) await trx.updateTable('hr_loans').set({ status: 'active' }).where('id', '=', loanId).where('status', '=', 'closed').execute();
  }
}

/** A loan whose installments are all paid is closed (payroll deductions call this too). */
export async function closeIfRepaid(trx: Kysely<TenantDatabase>, loanId: string): Promise<void> {
  const open = await trx
    .selectFrom('hr_loan_installments')
    .select('id')
    .where('loan_id', '=', loanId)
    .whereRef('paid_minor', '<', 'amount_minor')
    .executeTakeFirst();
  if (!open) await trx.updateTable('hr_loans').set({ status: 'closed' }).where('id', '=', loanId).where('status', '=', 'active').execute();
}
