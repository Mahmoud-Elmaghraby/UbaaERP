import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Gap #17: HR money documents can be undone by a reversing document — nothing is deleted.
 *  - hr_payroll_payments: a salary payment can be voided (its lines go back to unpaid). `line_ids`
 *    keeps which lines it paid, since voiding clears their payment_id.
 *  - hr_payroll_runs: a posted run with no live payment can be reversed ('reversed', read-only). Its
 *    lines are flagged `reversed` and stop holding the employee's month, so a corrected run — created
 *    automatically, linked both ways — can take it.
 *  - hr_loans: a paid-out loan nobody repaid yet can be voided; hr_loan_repayments: a cash
 *    repayment can be voided.
 *  - hr_loan_settlements: which payroll line or cash repayment paid how much of which installment.
 *    Before this the installments only kept a running paid_minor, so nothing could be given back
 *    exactly. Existing payments are replayed below with the same rule that allocated them.
 */
const VOID_COLUMNS = sql.raw(`
  ADD COLUMN void_date DATE,
  ADD COLUMN void_reason TEXT,
  ADD COLUMN voided_at TIMESTAMPTZ,
  ADD COLUMN voided_by UUID REFERENCES users (id) ON DELETE SET NULL`);

const migration: TenantMigration = {
  name: '0145_hr_reversals',
  async up(db) {
    // ── salary payments ──
    await sql`
      ALTER TABLE hr_payroll_payments
        ADD COLUMN status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'voided')),
        ADD COLUMN line_ids UUID[] NOT NULL DEFAULT '{}',
        ${VOID_COLUMNS}
    `.execute(db);
    await sql`
      UPDATE hr_payroll_payments p
         SET line_ids = coalesce((SELECT array_agg(l.id) FROM hr_payroll_lines l WHERE l.payment_id = p.id), '{}')
    `.execute(db);

    // ── payroll runs and lines ──
    await sql`ALTER TABLE hr_payroll_runs DROP CONSTRAINT IF EXISTS hr_payroll_runs_status_check`.execute(db);
    await sql`
      ALTER TABLE hr_payroll_runs
        ADD CONSTRAINT hr_payroll_runs_status_check CHECK (status IN ('draft', 'posted', 'paid', 'reversed')),
        ADD COLUMN reversal_date DATE,
        ADD COLUMN reversal_reason TEXT,
        ADD COLUMN reversed_at TIMESTAMPTZ,
        ADD COLUMN reversed_by UUID REFERENCES users (id) ON DELETE SET NULL,
        ADD COLUMN replaces_run_id UUID REFERENCES hr_payroll_runs (id) ON DELETE SET NULL
    `.execute(db);
    await sql`ALTER TABLE hr_payroll_lines ADD COLUMN reversed BOOLEAN NOT NULL DEFAULT FALSE`.execute(db);
    await sql`ALTER TABLE hr_payroll_lines DROP CONSTRAINT IF EXISTS hr_payroll_lines_one_per_month`.execute(db);
    await sql`CREATE UNIQUE INDEX hr_payroll_lines_one_per_month ON hr_payroll_lines (employee_id, pay_month) WHERE NOT reversed`.execute(db);

    // ── loans and cash repayments ──
    await sql`ALTER TABLE hr_loans DROP CONSTRAINT IF EXISTS hr_loans_status_check`.execute(db);
    await sql`ALTER TABLE hr_loans DROP CONSTRAINT IF EXISTS hr_loans_paid_out`.execute(db);
    await sql`
      ALTER TABLE hr_loans
        ADD CONSTRAINT hr_loans_status_check CHECK (status IN ('pending', 'approved', 'active', 'closed', 'rejected', 'cancelled', 'voided')),
        ADD CONSTRAINT hr_loans_paid_out CHECK ((status IN ('active', 'closed', 'voided')) = (disbursed_on IS NOT NULL AND treasury_id IS NOT NULL)),
        ${VOID_COLUMNS}
    `.execute(db);
    await sql`
      ALTER TABLE hr_loan_repayments
        ADD COLUMN status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'voided')),
        ${VOID_COLUMNS}
    `.execute(db);

    // ── the settlement trace ──
    await sql`
      CREATE TABLE hr_loan_settlements (
        id UUID PRIMARY KEY,
        installment_id UUID NOT NULL REFERENCES hr_loan_installments (id) ON DELETE CASCADE,
        amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
        payroll_line_id UUID REFERENCES hr_payroll_lines (id) ON DELETE RESTRICT,
        repayment_id UUID REFERENCES hr_loan_repayments (id) ON DELETE RESTRICT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT hr_loan_settlements_one_source CHECK (num_nonnulls(payroll_line_id, repayment_id) = 1)
      )
    `.execute(db);
    await sql`CREATE INDEX hr_loan_settlements_installment_idx ON hr_loan_settlements (installment_id)`.execute(db);
    await sql`CREATE INDEX hr_loan_settlements_line_idx ON hr_loan_settlements (payroll_line_id) WHERE payroll_line_id IS NOT NULL`.execute(db);
    await sql`CREATE INDEX hr_loan_settlements_repayment_idx ON hr_loan_settlements (repayment_id) WHERE repayment_id IS NOT NULL`.execute(db);

    await backfillSettlements(db);
  },
};

interface Installment {
  id: string;
  loanId: string;
  employeeId: string;
  sequence: number;
  dueMonth: string;
  /** What is really paid on it today: the replay never goes past it. */
  target: bigint;
  given: bigint;
}

/**
 * Replays every payroll deduction and cash repayment in date order, with the rules that allocated
 * them: a payroll line pays the employee's installments due up to its month (oldest month first,
 * then sequence); a cash repayment pays its own loan's installments by sequence. Each step is
 * capped at what the installment really holds, so the trace never claims more than was paid.
 * Exported (with an employee filter) so the integration suite can check the replay.
 */
export async function backfillSettlements(db: Parameters<TenantMigration['up']>[0], onlyEmployeeIds?: string[]): Promise<void> {
  const only = onlyEmployeeIds ? sql`AND l.employee_id = ANY(${onlyEmployeeIds}::uuid[])` : sql``;
  const rows = await sql<{ id: string; loan_id: string; employee_id: string; sequence: number; due_month: string; paid_minor: string }>`
    SELECT i.id, i.loan_id, l.employee_id, i.sequence, to_char(i.due_month, 'YYYY-MM-DD') AS due_month, i.paid_minor::text AS paid_minor
      FROM hr_loan_installments i
      JOIN hr_loans l ON l.id = i.loan_id
     WHERE l.employee_id IN (SELECT l2.employee_id FROM hr_loans l2 JOIN hr_loan_installments i2 ON i2.loan_id = l2.id WHERE i2.paid_minor > 0)
       ${only}
  `.execute(db);
  if (rows.rows.length === 0) return;
  const installments: Installment[] = rows.rows.map((r) => ({
    id: r.id,
    loanId: r.loan_id,
    employeeId: r.employee_id,
    sequence: r.sequence,
    dueMonth: r.due_month,
    target: BigInt(r.paid_minor),
    given: 0n,
  }));

  const events = await sql<{ kind: 'line' | 'repayment'; id: string; employee_id: string; loan_id: string | null; month: string | null; amount: string; at: string; seq: string }>`
    SELECT 'line' AS kind, pl.id, pl.employee_id, NULL::uuid AS loan_id, to_char(pl.pay_month, 'YYYY-MM-DD') AS month, pl.loan_minor::text AS amount,
           to_char((pl.pay_month + interval '1 month' - interval '1 day')::date, 'YYYY-MM-DD') AS at, coalesce(r.posted_at, r.created_at)::text AS seq
      FROM hr_payroll_lines pl
      JOIN hr_payroll_runs r ON r.id = pl.run_id
     WHERE r.status IN ('posted', 'paid') AND pl.loan_minor > 0
    UNION ALL
    SELECT 'repayment', rp.id, l.employee_id, rp.loan_id, NULL, rp.amount_minor::text, to_char(rp.repaid_on, 'YYYY-MM-DD'), rp.created_at::text
      FROM hr_loan_repayments rp
      JOIN hr_loans l ON l.id = rp.loan_id
     WHERE rp.status = 'posted'
     ORDER BY at, seq
  `.execute(db);

  const values: { id: string; installment_id: string; amount_minor: string; payroll_line_id: string | null; repayment_id: string | null }[] = [];
  for (const e of events.rows) {
    const candidates =
      e.kind === 'line'
        ? installments
            .filter((i) => i.employeeId === e.employee_id && i.dueMonth <= e.month!)
            .sort((a, b) => a.dueMonth.localeCompare(b.dueMonth) || a.sequence - b.sequence)
        : installments.filter((i) => i.loanId === e.loan_id).sort((a, b) => a.sequence - b.sequence);
    let left = BigInt(e.amount);
    for (const i of candidates) {
      if (left <= 0n) break;
      const take = i.target - i.given < left ? i.target - i.given : left;
      if (take <= 0n) continue;
      i.given += take;
      left -= take;
      values.push({
        id: randomUUID(),
        installment_id: i.id,
        amount_minor: take.toString(),
        payroll_line_id: e.kind === 'line' ? e.id : null,
        repayment_id: e.kind === 'repayment' ? e.id : null,
      });
    }
  }
  for (let start = 0; start < values.length; start += 500) {
    await db.insertInto('hr_loan_settlements').values(values.slice(start, start + 500)).execute();
  }
  const unmatched = installments.filter((i) => i.given !== i.target).length;
  if (unmatched > 0) console.warn(`[0145_hr_reversals] ${unmatched} loan installment(s) only partly traced to their payments.`);
}

export default migration;
