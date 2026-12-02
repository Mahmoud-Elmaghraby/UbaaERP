import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import {
  createLoanSchema,
  createPayAdjustmentsSchema,
  disburseLoanSchema,
  hrVoidSchema,
  loanFromCustodySchema,
  loanDecisionSchema,
  loanQuerySchema,
  payAdjustmentQuerySchema,
  postponeLoanSchema,
  repayLoanSchema,
  type CreateLoanDto,
  type CreatePayAdjustmentsDto,
  type DisburseLoanDto,
  type HrVoidDto,
  type LoanDecisionDto,
  type LoanDto,
  type LoanFromCustodyDto,
  type LoanQueryDto,
  type LoanSummaryDto,
  type PayAdjustmentDto,
  type PayAdjustmentQueryDto,
  type PostponeLoanDto,
  type RepayLoanDto,
  LIST_PAGE_DEFAULT_SIZE,
  type DocumentPageDto,
} from '@erp-platform/contracts';
import { listScopeOf } from '../../../shared/list-scope/list-scope';
import { requestedPage, toDocumentPageDto } from '../../../shared/list-scope/paged-documents';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { CurrentUser } from '../../../shared/auth/current-user.decorator';
import type { JwtAccessPayload } from '../../../shared/auth/jwt-payload.type';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { RequireAnyPermission, RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { PlanFeatureGuard } from '../../../shared/auth/plan-feature.guard';
import { RequireFeature } from '../../../shared/auth/require-feature.decorator';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { HR_PERMISSIONS as HR } from '../../../shared/auth/hr-permissions';
import { AuditChanges, NoAudit } from '../../../shared/audit/audit-changes.interceptor';
import { CheckDocumentDates } from '../../../shared/app-settings/document-date';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { LoansService } from '../application/loans.service';

/**
 * Employee loans. Paying out, repaying and voiding either are audited through their own outbox
 * events (hr.loan.disbursed / repaid / voided / repayment_voided); the other writes through @AuditChanges.
 */
@UseGuards(JwtAuthGuard, PermissionsGuard, PlanFeatureGuard)
@RequireFeature(FEATURE_KEYS.HR)
@RequirePermissions(HR.loansManage)
@AuditChanges('hr', 'loan', { table: 'hr_loans' })
@Controller('hr/loans')
export class LoansController {
  constructor(
    private readonly service: LoansService,
    private readonly connections: TenantConnectionManager,
  ) {}

  @Get()
  @RequirePermissions()
  @RequireAnyPermission(HR.loansView, HR.loansManage, HR.loansApprove)
  async list(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(loanQuerySchema)) query: LoanQueryDto,
  ): Promise<LoanSummaryDto[] | DocumentPageDto<LoanSummaryDto>> {
    const db = this.connections.getClient(schema);
    // With `limit`: one page (gap #59). Without: the plain list (scripts / tests).
    const paging = requestedPage(query, LIST_PAGE_DEFAULT_SIZE);
    if (paging) {
      const page = await this.service.page(db, query, await listScopeOf(db, user), paging);
      return toDocumentPageDto(page, page.rows, paging);
    }
    return this.service.list(db, query);
  }

  @Get(':id')
  @RequirePermissions()
  @RequireAnyPermission(HR.loansView, HR.loansManage, HR.loansApprove)
  get(@CurrentTenantSchema() schema: string, @Param('id', new ParseUUIDPipe()) id: string): Promise<LoanDto> {
    return this.service.get(this.connections.getClient(schema), id);
  }

  @Post()
  create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createLoanSchema)) body: CreateLoanDto,
  ): Promise<LoanDto> {
    return this.service.create(this.connections.getClient(schema), body, user.sub);
  }

  /** A custody's unreturned balance → a loan deducted from the holder's salary (approved and paid in one step). */
  @Post('from-custody')
  @RequirePermissions(HR.loansManage, HR.loansApprove)
  @NoAudit('the service emits the hr.loan.disbursed Outbox event')
  @CheckDocumentDates('date')
  fromCustody(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(loanFromCustodySchema)) body: LoanFromCustodyDto,
  ): Promise<LoanDto> {
    return this.service.fromCustody(this.connections.getClient(schema), body, { schema, userId: user.sub });
  }

  @Post(':id/approve')
  @RequirePermissions(HR.loansApprove)
  approve(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(loanDecisionSchema)) body: LoanDecisionDto,
  ): Promise<LoanDto> {
    return this.service.approve(this.connections.getClient(schema), id, body, user.sub);
  }

  @Post(':id/reject')
  @RequirePermissions(HR.loansApprove)
  reject(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(loanDecisionSchema)) body: LoanDecisionDto,
  ): Promise<LoanDto> {
    return this.service.reject(this.connections.getClient(schema), id, body, user.sub);
  }

  @Post(':id/cancel')
  @RequirePermissions()
  @RequireAnyPermission(HR.loansManage, HR.loansApprove)
  cancel(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(loanDecisionSchema)) body: LoanDecisionDto,
  ): Promise<LoanDto> {
    return this.service.cancel(this.connections.getClient(schema), id, body, user.sub);
  }

  @Post(':id/disburse')
  @NoAudit('the service emits the hr.loan.disbursed Outbox event')
  @CheckDocumentDates('date')
  disburse(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(disburseLoanSchema)) body: DisburseLoanDto,
  ): Promise<LoanDto> {
    return this.service.disburse(this.connections.getClient(schema), id, body, { schema, userId: user.sub });
  }

  @Post(':id/repay')
  @NoAudit('the service emits the hr.loan.repaid Outbox event')
  @CheckDocumentDates('date')
  repay(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(repayLoanSchema)) body: RepayLoanDto,
  ): Promise<LoanDto> {
    return this.service.repay(this.connections.getClient(schema), id, body, { schema, userId: user.sub });
  }

  @Post(':id/postpone')
  postpone(
    @CurrentTenantSchema() schema: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(postponeLoanSchema)) body: PostponeLoanDto,
  ): Promise<LoanDto> {
    return this.service.postpone(this.connections.getClient(schema), id, body);
  }

  /** Gap #17: voids the payout of a loan nothing was repaid on (money back to its treasury). */
  @Post(':id/void')
  @NoAudit('the service emits the hr.loan.voided Outbox event')
  @RequirePermissions(HR.loansApprove)
  voidLoan(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(hrVoidSchema)) body: HrVoidDto,
  ): Promise<LoanDto> {
    return this.service.voidLoan(this.connections.getClient(schema), id, body, { schema, userId: user.sub });
  }

  /** Gap #17: voids a cash repayment (the installments it paid reopen). */
  @Post(':id/repayments/:repaymentId/void')
  @NoAudit('the service emits the hr.loan.repayment_voided Outbox event')
  @RequirePermissions(HR.loansApprove)
  voidRepayment(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('repaymentId', new ParseUUIDPipe()) repaymentId: string,
    @Body(new ZodValidationPipe(hrVoidSchema)) body: HrVoidDto,
  ): Promise<LoanDto> {
    return this.service.voidRepayment(this.connections.getClient(schema), id, repaymentId, body, { schema, userId: user.sub });
  }
}

/** Bonuses and penalties — pay items, so they follow the salary permissions. */
@UseGuards(JwtAuthGuard, PermissionsGuard, PlanFeatureGuard)
@RequireFeature(FEATURE_KEYS.HR)
@RequirePermissions(HR.salariesManage)
@AuditChanges('hr', 'pay_adjustment', { table: 'hr_pay_adjustments' })
@Controller('hr/pay-adjustments')
export class PayAdjustmentsController {
  constructor(
    private readonly service: LoansService,
    private readonly connections: TenantConnectionManager,
  ) {}

  @Get()
  @RequirePermissions()
  @RequireAnyPermission(HR.salariesView, HR.salariesManage)
  list(
    @CurrentTenantSchema() schema: string,
    @Query(new ZodValidationPipe(payAdjustmentQuerySchema)) query: PayAdjustmentQueryDto,
  ): Promise<PayAdjustmentDto[]> {
    return this.service.listAdjustments(this.connections.getClient(schema), query);
  }

  @Post()
  create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createPayAdjustmentsSchema)) body: CreatePayAdjustmentsDto,
  ): Promise<{ created: number }> {
    return this.service.createAdjustments(this.connections.getClient(schema), body, user.sub);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(@CurrentTenantSchema() schema: string, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    await this.service.deleteAdjustment(this.connections.getClient(schema), id);
  }
}
