import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { AlertTriangle } from 'lucide-react';
import type { CustomerCreditCheckDto } from '@erp-platform/contracts';

import { confirmDialog, confirmWithReason } from '../../../components/feedback/confirm-dialog';
import { formatMoney } from '../../../lib/money';

/**
 * Customer credit on the sales screens: the credit limit (migration 0109) and overdue invoices (W1). The server
 * enforces both on confirm / post; these only explain them up front and collect the override reason.
 */

function overLimit(check: CustomerCreditCheckDto | undefined): boolean {
  return Boolean(check?.exceeded);
}

function hasOverdue(check: CustomerCreditCheckDto | undefined): boolean {
  return Boolean(check && check.overdueMode !== 'off' && check.overdueCount > 0);
}

/** A 'block' the user would go past (over the limit, or invoices overdue). */
function hitsBlock(check: CustomerCreditCheckDto): boolean {
  return (overLimit(check) && check.mode === 'block') || (hasOverdue(check) && check.overdueMode === 'block');
}

/** Something to tell the user before confirming / posting. */
export function creditNeedsAttention(check: CustomerCreditCheckDto | undefined): boolean {
  return overLimit(check) || hasOverdue(check);
}

/** A 'block' the user may go past — the request then needs a reason (e.g. «collect now», which skips the warnings). */
export function needsOverrideReason(check: CustomerCreditCheckDto | undefined): boolean {
  return Boolean(check && hitsBlock(check) && check.canOverride);
}

/** A 'block' and the user may not override → the action is disabled. */
export function isCreditBlocked(check: CustomerCreditCheckDto | undefined): boolean {
  return Boolean(check && hitsBlock(check) && !check.canOverride);
}

/**
 * Before confirming / posting. Nothing to say → goes ahead ({}); a warning → asks first; a block the user may
 * override → asks for the reason (sent with the request, kept in the audit log); a block → refused (false).
 */
export async function confirmCreditLimit(
  check: CustomerCreditCheckDto | undefined,
  t: TFunction,
): Promise<false | { creditOverrideReason?: string }> {
  if (!check || !creditNeedsAttention(check)) return {};
  if (isCreditBlocked(check)) return false;
  const message = creditMessages(check, t).join('\n');
  if (hitsBlock(check)) {
    const reason = await confirmWithReason(`${message}\n${t('sales.creditLimit.overrideAsk')}`, {
      title: t('sales.creditLimit.title'),
      confirmLabel: t('sales.creditLimit.proceed'),
      reasonLabel: t('sales.creditLimit.reason'),
    });
    return reason ? { creditOverrideReason: reason } : false;
  }
  const ok = await confirmDialog(`${message}\n${t('sales.creditLimit.proceedAsk')}`, {
    title: t('sales.creditLimit.title'),
    confirmLabel: t('sales.creditLimit.proceed'),
  });
  return ok ? {} : false;
}

function creditMessages(check: CustomerCreditCheckDto, t: TFunction): string[] {
  const money = (minor: string) => formatMoney(minor, check.currency);
  const lines: string[] = [];
  if (overLimit(check)) {
    lines.push(
      t('sales.creditLimit.exceeded', {
        limit: money(check.limitMinorUnits ?? '0'),
        exposure: money(check.exposureMinorUnits),
        balance: money(check.balanceMinorUnits),
      }),
    );
    const extra: string[] = [];
    if (check.pendingOrdersMinorUnits !== '0') extra.push(t('sales.creditLimit.pendingOrders', { amount: money(check.pendingOrdersMinorUnits) }));
    if (check.chequesInHandMinorUnits !== '0') extra.push(t('sales.creditLimit.chequesInHand', { amount: money(check.chequesInHandMinorUnits) }));
    if (extra.length) lines.push(t('sales.creditLimit.includes', { parts: extra.join('، ') }));
  }
  if (hasOverdue(check)) {
    lines.push(t('sales.creditLimit.overdue', { count: check.overdueCount, amount: money(check.overdueMinorUnits), days: check.oldestOverdueDays }));
  }
  return lines;
}

/** Amber callout shown when the customer is over the limit with this document, or has overdue invoices. */
export function CreditLimitCallout({ check }: { check: CustomerCreditCheckDto | undefined }) {
  const { t } = useTranslation();
  if (!check || !creditNeedsAttention(check)) return null;
  const blocked = isCreditBlocked(check);
  return (
    <div role="alert" className="flex items-start gap-2 rounded-lg bg-warning-soft px-3 py-2.5 text-sm text-warning">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="grid gap-0.5">
        {creditMessages(check, t).map((line) => (
          <span key={line} className="font-medium">
            {line}
          </span>
        ))}
        <span className="text-xs">
          {blocked ? t('sales.creditLimit.blockedHint') : hitsBlock(check) ? t('sales.creditLimit.overrideHint') : t('sales.creditLimit.warnHint')}
        </span>
      </div>
    </div>
  );
}
