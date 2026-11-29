import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { withTransaction } from '../../../database/tenant/transaction.util';
import type { DomainEventPayload } from '../../../shared/events/domain-event';
import { OnOutboxEvent } from '../../../shared/events/on-outbox-event.decorator';
import { BusinessRuleError } from '../../../shared/errors/domain-errors';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { addMonths } from '../domain/loan';

/** Sales' approved commission sheet, its lines settled through payroll (see CommissionSheetsService — not imported, CLAUDE.md §2.6). */
interface ToPayrollMetadata {
  number: string;
  /** 'YYYY-MM-01'. */
  month: string;
  lines: { lineId: string; employeeId: string; repName: string; amountMinorUnits: string }[];
}
interface PayrollWithdrawnMetadata {
  number: string;
  lineIds: string[];
}

/**
 * Reps' commissions on the payslip (migration 0157). Each payroll line of an approved commission
 * sheet becomes a 'commission' pay adjustment for the sheet's month — or, when that month's payroll
 * of the employee is already posted, the first later month not posted yet — so the next payroll run
 * picks it up. Payroll books it Dr commissions payable (the sheet already took the expense). A voided
 * sheet takes its untaken adjustments back; the sheet refuses the void once a payroll took one.
 */
@Injectable()
export class HrCommissionListener {
  private readonly logger = new Logger(HrCommissionListener.name);

  constructor(private readonly connections: TenantConnectionManager) {}

  @OnOutboxEvent('sales.commission_sheet.to_payroll', { requiresFeature: FEATURE_KEYS.HR })
  async handleToPayroll(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as ToPayrollMetadata | undefined;
    if (!m?.lines?.length) return;
    const db = this.connections.getClient(payload.schema);
    await withTransaction(db, async (trx) => {
      for (const line of m.lines) {
        const payMonth = await firstOpenMonth(trx, line.employeeId, m.month);
        await trx
          .insertInto('hr_pay_adjustments')
          .values({
            id: randomUUID(),
            employee_id: line.employeeId,
            kind: 'commission',
            pay_month: payMonth,
            amount_minor: line.amountMinorUnits,
            days: null,
            reason: `عمولة ${m.month.slice(0, 7)} — ${m.number}`,
            commission_sheet_line_id: line.lineId,
            created_by: payload.actorUserId ?? null,
          })
          .onConflict((oc) => oc.column('commission_sheet_line_id').where('commission_sheet_line_id', 'is not', null).doNothing())
          .execute();
      }
    });
  }

  @OnOutboxEvent('sales.commission_sheet.payroll_withdrawn', { requiresFeature: FEATURE_KEYS.HR })
  async handleWithdrawn(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as PayrollWithdrawnMetadata | undefined;
    if (!m?.lineIds?.length) return;
    const db = this.connections.getClient(payload.schema);
    const taken = await db
      .selectFrom('hr_pay_adjustments')
      .select('id')
      .where('commission_sheet_line_id', 'in', m.lineIds)
      .where('payroll_run_id', 'is not', null)
      .executeTakeFirst();
    if (taken) {
      // The sheet checks this before voiding; a run posted in between must be reversed first.
      throw new BusinessRuleError(`A payroll run took commissions of voided sheet ${m.number}.`, {
        code: 'COMMISSION_SHEET.IN_PAYROLL',
        params: { number: m.number },
      });
    }
    const deleted = await db.deleteFrom('hr_pay_adjustments').where('commission_sheet_line_id', 'in', m.lineIds).executeTakeFirst();
    this.logger.log(`Commission sheet ${m.number} voided: ${deleted.numDeletedRows} pay adjustment(s) withdrawn.`);
  }
}

/** The sheet's month, or the first later month whose payroll of the employee is not posted yet. */
async function firstOpenMonth(db: Kysely<TenantDatabase>, employeeId: string, month: string): Promise<string> {
  const posted = new Set(
    (
      await db
        .selectFrom('hr_payroll_lines as l')
        .innerJoin('hr_payroll_runs as r', 'r.id', 'l.run_id')
        .select('l.pay_month')
        .where('l.employee_id', '=', employeeId)
        .where('l.reversed', '=', false)
        .where('r.status', 'in', ['posted', 'paid'])
        .where('l.pay_month', '>=', month)
        .execute()
    ).map((r) => r.pay_month),
  );
  let candidate = month;
  while (posted.has(candidate)) candidate = addMonths(candidate, 1);
  return candidate;
}
