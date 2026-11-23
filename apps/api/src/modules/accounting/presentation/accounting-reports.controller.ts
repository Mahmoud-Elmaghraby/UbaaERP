import { vatReturnSchema, type VatReturnDto } from '@erp-platform/contracts';
import { TenantSettingsService } from '../../settings/application/services/tenant-settings.service';
import { BadRequestException, Controller, Get, Query, UseGuards } from '@nestjs/common';
import {
  generalLedgerReportSchema,
  trialBalanceReportSchema,
  incomeStatementReportSchema,
  balanceSheetReportSchema,
  cashFlowReportSchema,
  type GeneralLedgerReportDto,
  type TrialBalanceReportDto,
  type IncomeStatementReportDto,
  type BalanceSheetReportDto,
  type CashFlowReportDto,
} from '@erp-platform/contracts';
import type {
  GeneralLedgerReport,
  TrialBalanceReport,
  IncomeStatementReport,
  BalanceSheetReport,
  CashFlowReport,
} from '../domain/accounting-report.entity';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { PlanFeatureGuard } from '../../../shared/auth/plan-feature.guard';
import { RequireAnyPermission } from '../../../shared/auth/require-permissions.decorator';
import { RequireFeature } from '../../../shared/auth/require-feature.decorator';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { AccountingReportsService, type ReportDimensionFilters } from '../application/services/accounting-reports.service';
import { moneyToDto } from './money.mapper';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isDay(value: string | undefined): value is string {
  return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function assertOptionalDay(value: string | undefined, name: string): void {
  if (value && !isDay(value)) throw new BadRequestException(`Query parameter "${name}" must be YYYY-MM-DD.`);
}

/** Branch / cost-center query filters. branchIds is only ever set by BranchAccessInterceptor. */
function dimensions(costCenterId?: string, branchId?: string, branchIds?: string): ReportDimensionFilters {
  for (const id of [costCenterId, branchId, ...(branchIds ? branchIds.split(',') : [])]) {
    if (id && !UUID.test(id)) throw new BadRequestException('Invalid branch or cost center id.');
  }
  return {
    costCenterId: costCenterId || undefined,
    branchId: branchId || undefined,
    branchIds: branchIds ? branchIds.split(',').filter(Boolean) : undefined,
  };
}

function generalLedgerToDto(report: GeneralLedgerReport): GeneralLedgerReportDto {
  return generalLedgerReportSchema.parse({
    ...report,
    openingBalance: moneyToDto(report.openingBalance),
    closingBalance: moneyToDto(report.closingBalance),
    lines: report.lines.map((line) => ({
      ...line,
      debitAmount: moneyToDto(line.debitAmount),
      creditAmount: moneyToDto(line.creditAmount),
      runningBalance: moneyToDto(line.runningBalance),
    })),
  });
}

function trialBalanceToDto(report: TrialBalanceReport): TrialBalanceReportDto {
  return trialBalanceReportSchema.parse({
    ...report,
    totals: {
      openingDebit: moneyToDto(report.totals.openingDebit),
      openingCredit: moneyToDto(report.totals.openingCredit),
      periodDebit: moneyToDto(report.totals.periodDebit),
      periodCredit: moneyToDto(report.totals.periodCredit),
      closingDebit: moneyToDto(report.totals.closingDebit),
      closingCredit: moneyToDto(report.totals.closingCredit),
    },
    totalDebit: moneyToDto(report.totalDebit),
    totalCredit: moneyToDto(report.totalCredit),
    rows: report.rows.map((row) => ({
      ...row,
      openingDebit: moneyToDto(row.openingDebit),
      openingCredit: moneyToDto(row.openingCredit),
      periodDebit: moneyToDto(row.periodDebit),
      periodCredit: moneyToDto(row.periodCredit),
      closingDebit: moneyToDto(row.closingDebit),
      closingCredit: moneyToDto(row.closingCredit),
      totalDebit: moneyToDto(row.totalDebit),
      totalCredit: moneyToDto(row.totalCredit),
      balance: moneyToDto(row.balance),
    })),
  });
}

function incomeStatementToDto(report: IncomeStatementReport): IncomeStatementReportDto {
  return incomeStatementReportSchema.parse({
    ...report,
    totalRevenue: moneyToDto(report.totalRevenue),
    totalCostOfSales: moneyToDto(report.totalCostOfSales),
    grossProfit: moneyToDto(report.grossProfit),
    totalExpense: moneyToDto(report.totalExpense),
    netIncome: moneyToDto(report.netIncome),
    revenueRows: report.revenueRows.map((row) => ({ ...row, amount: moneyToDto(row.amount) })),
    costOfSalesRows: report.costOfSalesRows.map((row) => ({ ...row, amount: moneyToDto(row.amount) })),
    expenseRows: report.expenseRows.map((row) => ({ ...row, amount: moneyToDto(row.amount) })),
  });
}

function balanceSheetToDto(report: BalanceSheetReport): BalanceSheetReportDto {
  return balanceSheetReportSchema.parse({
    ...report,
    totalAssets: moneyToDto(report.totalAssets),
    totalLiabilities: moneyToDto(report.totalLiabilities),
    priorYearsEarnings: moneyToDto(report.priorYearsEarnings),
    currentYearEarnings: moneyToDto(report.currentYearEarnings),
    totalEquity: moneyToDto(report.totalEquity),
    assetRows: report.assetRows.map((row) => ({ ...row, amount: moneyToDto(row.amount) })),
    liabilityRows: report.liabilityRows.map((row) => ({ ...row, amount: moneyToDto(row.amount) })),
    equityRows: report.equityRows.map((row) => ({ ...row, amount: moneyToDto(row.amount) })),
  });
}

function cashFlowToDto(report: CashFlowReport): CashFlowReportDto {
  return cashFlowReportSchema.parse({
    ...report,
    netIncome: moneyToDto(report.netIncome),
    netCashFromOperations: moneyToDto(report.netCashFromOperations),
    openingCash: moneyToDto(report.openingCash),
    closingCash: moneyToDto(report.closingCash),
    adjustments: report.adjustments.map((row) => ({ ...row, changeAmount: moneyToDto(row.changeAmount) })),
  });
}

/**
 * دفتر الأستاذ / ميزان المراجعة / القوائم المالية (CLAUDE.md §10 — step
 * 5, Accounting, Stage 2b). Every endpoint here is read-only and
 * computed on the fly by AccountingReportsService — none of these back
 * a stored table, so there is no create/update/delete surface, just
 * GET with query filters. See the terminology map in
 * claude/accounting-module-research.md.
 *
 * Gated behind PlanFeatureGuard (FEATURE_KEYS.ACCOUNTING) — see
 * ChartOfAccountsController's class comment.
 */
@UseGuards(JwtAuthGuard, PermissionsGuard, PlanFeatureGuard)
@RequireAnyPermission('accounting.view', 'accounting.manage', 'accounting.periods')
@RequireFeature(FEATURE_KEYS.ACCOUNTING)
@Controller('accounting-reports')
export class AccountingReportsController {
  constructor(
    private readonly service: AccountingReportsService,
    private readonly connections: TenantConnectionManager,
    private readonly tenantSettings: TenantSettingsService,
  ) {}

  @Get('general-ledger')
  async generalLedger(
    @CurrentTenantSchema() schema: string,
    @Query('accountId') accountId?: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
    @Query('costCenterId') costCenterId?: string,
    @Query('branchId') branchId?: string,
    @Query('branchIds') branchIds?: string,
  ): Promise<GeneralLedgerReportDto> {
    if (!accountId || !UUID.test(accountId)) {
      throw new BadRequestException('Query parameter "accountId" is required.');
    }
    assertOptionalDay(fromDate, 'fromDate');
    assertOptionalDay(toDate, 'toDate');
    const db = this.connections.getClient(schema);
    const report = await this.service.generalLedger(db, accountId, fromDate || undefined, toDate || undefined, dimensions(costCenterId, branchId, branchIds));
    return generalLedgerToDto(report);
  }

  /** إقرار ضريبة القيمة المضافة — output vs input VAT for a period (YYYY-MM-DD, inclusive). */
  @Get('vat-return')
  async vatReturn(
    @CurrentTenantSchema() schema: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
  ): Promise<VatReturnDto> {
    if (!isDay(fromDate) || !isDay(toDate)) {
      throw new BadRequestException('Query parameters "fromDate" and "toDate" (YYYY-MM-DD) are required.');
    }
    const db = this.connections.getClient(schema);
    const tenantCurrency = (await this.tenantSettings.get(db)).currencyCode;
    return vatReturnSchema.parse(await this.service.vatReturn(db, fromDate, toDate, tenantCurrency));
  }

  /**
   * ميزان المراجعة. Either `asOfDate` (cumulative to that day) or `toDate` with an optional
   * `fromDate` (opening / period / closing columns). `level` rolls accounts up to that tree
   * level; omitted = leaf accounts.
   */
  @Get('trial-balance')
  async trialBalance(
    @CurrentTenantSchema() schema: string,
    @Query('asOfDate') asOfDate?: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
    @Query('level') level?: string,
    @Query('costCenterId') costCenterId?: string,
    @Query('branchId') branchId?: string,
    @Query('branchIds') branchIds?: string,
  ): Promise<TrialBalanceReportDto> {
    const to = toDate || asOfDate;
    if (!isDay(to)) {
      throw new BadRequestException('Query parameter "toDate" or "asOfDate" (YYYY-MM-DD) is required.');
    }
    assertOptionalDay(fromDate, 'fromDate');
    if (fromDate && fromDate > to) {
      throw new BadRequestException('"fromDate" must not be after "toDate".');
    }
    let rollUpLevel: number | undefined;
    if (level) {
      rollUpLevel = Number(level);
      if (!Number.isInteger(rollUpLevel) || rollUpLevel < 1 || rollUpLevel > 20) {
        throw new BadRequestException('Query parameter "level" must be a whole number from 1.');
      }
    }
    const db = this.connections.getClient(schema);
    const report = await this.service.trialBalance(db, {
      toDate: to,
      fromDate: fromDate || undefined,
      level: rollUpLevel,
      ...dimensions(costCenterId, branchId, branchIds),
    });
    return trialBalanceToDto(report);
  }

  @Get('income-statement')
  async incomeStatement(
    @CurrentTenantSchema() schema: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
    @Query('costCenterId') costCenterId?: string,
    @Query('branchId') branchId?: string,
    @Query('branchIds') branchIds?: string,
  ): Promise<IncomeStatementReportDto> {
    if (!fromDate || !toDate) {
      throw new BadRequestException('Query parameters "fromDate" and "toDate" are required.');
    }
    const db = this.connections.getClient(schema);
    const report = await this.service.incomeStatement(db, fromDate, toDate, dimensions(costCenterId, branchId, branchIds));
    return incomeStatementToDto(report);
  }

  @Get('balance-sheet')
  async balanceSheet(
    @CurrentTenantSchema() schema: string,
    @Query('asOfDate') asOfDate?: string,
  ): Promise<BalanceSheetReportDto> {
    if (!asOfDate) {
      throw new BadRequestException('Query parameter "asOfDate" is required.');
    }
    const db = this.connections.getClient(schema);
    const report = await this.service.balanceSheet(db, asOfDate);
    return balanceSheetToDto(report);
  }

  @Get('cash-flow-statement')
  async cashFlowStatement(
    @CurrentTenantSchema() schema: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
  ): Promise<CashFlowReportDto> {
    if (!fromDate || !toDate) {
      throw new BadRequestException('Query parameters "fromDate" and "toDate" are required.');
    }
    const db = this.connections.getClient(schema);
    const report = await this.service.cashFlowStatement(db, fromDate, toDate);
    return cashFlowToDto(report);
  }
}
