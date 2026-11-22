import { useQuery } from '@tanstack/react-query';
import type {
  BalanceSheetReportDto,
  CashFlowReportDto,
  GeneralLedgerReportDto,
  IncomeStatementReportDto,
  TrialBalanceReportDto,
  VatReturnDto,
} from '@erp-platform/contracts';

import { apiGet } from '../../../../lib/api-client';

/**
 * All four reports are read-only, computed on the fly (AccountingReportsService — none
 * back a stored table), and every one of them requires at least one query parameter the
 * backend rejects with a 400 if missing (accountId / asOfDate / fromDate+toDate — see
 * AccountingReportsController). Each hook below is `enabled` only once its own required
 * parameter(s) are present, matching that — the report view components gate their
 * "Run report" trigger the same way instead of firing on every keystroke.
 */

export function useGeneralLedgerReport(params: {
  accountId: string | undefined;
  fromDate?: string;
  toDate?: string;
  /** Only lines of this branch (فرع). */
  branchId?: string | null;
  /** Only lines tagged with this cost center (مركز تكلفة). */
  costCenterId?: string | null;
}) {
  const { accountId, fromDate, toDate, branchId, costCenterId } = params;
  return useQuery({
    queryKey: ['accounting-reports', 'general-ledger', accountId, fromDate, toDate, branchId ?? null, costCenterId ?? null],
    queryFn: () => {
      const qs = new URLSearchParams({ accountId: accountId as string });
      if (fromDate) qs.set('fromDate', fromDate);
      if (toDate) qs.set('toDate', toDate);
      if (branchId) qs.set('branchId', branchId);
      if (costCenterId) qs.set('costCenterId', costCenterId);
      return apiGet<GeneralLedgerReportDto>(`/accounting-reports/general-ledger?${qs.toString()}`);
    },
    enabled: Boolean(accountId),
  });
}

/**
 * ميزان المراجعة up to `toDate`. With `fromDate` it also returns opening and period columns;
 * `level` rolls accounts up to that tree level (null = leaf accounts).
 */
export function useTrialBalanceReport(
  toDate: string | undefined,
  options: { fromDate?: string | null; level?: number | null; branchId?: string | null; costCenterId?: string | null } = {},
) {
  const { fromDate, level, branchId, costCenterId } = options;
  return useQuery({
    queryKey: ['accounting-reports', 'trial-balance', toDate, fromDate ?? null, level ?? null, branchId ?? null, costCenterId ?? null],
    queryFn: () => {
      const qs = new URLSearchParams({ toDate: toDate as string });
      if (fromDate) qs.set('fromDate', fromDate);
      if (level) qs.set('level', String(level));
      if (branchId) qs.set('branchId', branchId);
      if (costCenterId) qs.set('costCenterId', costCenterId);
      return apiGet<TrialBalanceReportDto>(`/accounting-reports/trial-balance?${qs.toString()}`);
    },
    enabled: Boolean(toDate),
  });
}

export function useIncomeStatementReport(params: {
  fromDate: string | undefined;
  toDate: string | undefined;
  /** Only lines tagged with this cost center (مركز تكلفة). */
  costCenterId?: string | null;
  /** Only lines of this branch (فرع). */
  branchId?: string | null;
}) {
  const { fromDate, toDate, costCenterId, branchId } = params;
  return useQuery({
    queryKey: ['accounting-reports', 'income-statement', fromDate, toDate, costCenterId ?? null, branchId ?? null],
    queryFn: () =>
      apiGet<IncomeStatementReportDto>(
        `/accounting-reports/income-statement?fromDate=${fromDate}&toDate=${toDate}${costCenterId ? `&costCenterId=${costCenterId}` : ''}${branchId ? `&branchId=${branchId}` : ''}`,
      ),
    enabled: Boolean(fromDate) && Boolean(toDate),
  });
}

export function useBalanceSheetReport(asOfDate: string | undefined) {
  return useQuery({
    queryKey: ['accounting-reports', 'balance-sheet', asOfDate],
    queryFn: () =>
      apiGet<BalanceSheetReportDto>(`/accounting-reports/balance-sheet?asOfDate=${asOfDate}`),
    enabled: Boolean(asOfDate),
  });
}

export function useCashFlowReport(params: { fromDate: string | undefined; toDate: string | undefined }) {
  const { fromDate, toDate } = params;
  return useQuery({
    queryKey: ['accounting-reports', 'cash-flow-statement', fromDate, toDate],
    queryFn: () =>
      apiGet<CashFlowReportDto>(
        `/accounting-reports/cash-flow-statement?fromDate=${fromDate}&toDate=${toDate}`,
      ),
    enabled: Boolean(fromDate) && Boolean(toDate),
  });
}

/** إقرار ضريبة القيمة المضافة for a period. */
export function useVatReturnReport(params: { fromDate: string | undefined; toDate: string | undefined }) {
  const { fromDate, toDate } = params;
  return useQuery({
    queryKey: ['accounting-reports', 'vat-return', fromDate, toDate],
    queryFn: () => apiGet<VatReturnDto>(`/accounting-reports/vat-return?fromDate=${fromDate}&toDate=${toDate}`),
    enabled: Boolean(fromDate) && Boolean(toDate),
  });
}
