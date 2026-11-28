import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Query, UseGuards } from '@nestjs/common';
import {
  allocateFinancialCreditNoteSchema,
  createFinancialCreditNoteSchema,
  financialCreditNoteRowSchema,
  financialCreditNoteSchema,
  voidPaymentSchema,
  type AllocateFinancialCreditNoteDto,
  type CreateFinancialCreditNoteDto,
  type FinancialCreditNoteDto,
  type FinancialCreditNoteRowDto,
  type VoidPaymentDto,
} from '@erp-platform/contracts';
import { Money } from '@erp-platform/shared-kernel';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { CurrentUser } from '../../../shared/auth/current-user.decorator';
import type { JwtAccessPayload } from '../../../shared/auth/jwt-payload.type';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { SALES_PERMISSIONS as S } from '../../../shared/auth/trade-permissions';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import {
  FinancialCreditNotesService,
  type FinancialCreditNote,
  type FinancialCreditNoteWithDetails,
} from '../application/services/financial-credit-notes.service';
import { moneyFromDto, moneyToDto } from './money.mapper';
import { AuditAction, AuditedByEvents } from '../../../shared/audit/audit-changes.interceptor';

function rowToDto(note: FinancialCreditNote): FinancialCreditNoteRowDto {
  return financialCreditNoteRowSchema.parse({
    ...note,
    netAmount: moneyToDto(note.netAmount),
    tableTaxAmount: moneyToDto(note.tableTaxAmount),
    vatAmount: moneyToDto(note.vatAmount),
    withholdingAmount: moneyToDto(note.withholdingAmount),
    totalAmount: moneyToDto(note.totalAmount),
    allocatedAmount: moneyToDto(note.allocatedAmount),
    unallocatedAmount: moneyToDto(note.unallocatedAmount),
  });
}

function toDto(note: FinancialCreditNoteWithDetails): FinancialCreditNoteDto {
  return financialCreditNoteSchema.parse({
    ...rowToDto(note),
    lines: note.lines.map((line) => ({ ...line, amount: moneyToDto(line.amount), netAmount: moneyToDto(line.netAmount) })),
    allocations: note.allocations.map((a) => ({ ...a, amount: moneyToDto(a.amount) })),
  });
}

/** إشعارات دائنة مالية (migration 0142) — credit to a customer with no goods returned. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@AuditedByEvents('create publishes, post / void write Outbox events; the other writes have @AuditAction')
@Controller('financial-credit-notes')
export class FinancialCreditNotesController {
  constructor(
    private readonly connections: TenantConnectionManager,
    private readonly service: FinancialCreditNotesService,
  ) {}

  @Get()
  @RequirePermissions(S.view)
  async list(
    @CurrentTenantSchema() schema: string,
    @Query('customerId') customerId?: string,
    @Query('status') status?: string,
    @Query('salesInvoiceId') salesInvoiceId?: string,
  ): Promise<FinancialCreditNoteRowDto[]> {
    const notes = await this.service.list(this.connections.getClient(schema), { customerId, status, salesInvoiceId });
    return notes.map(rowToDto);
  }

  @Get(':id')
  @RequirePermissions(S.view)
  async get(@CurrentTenantSchema() schema: string, @Param('id') id: string): Promise<FinancialCreditNoteDto> {
    return toDto(await this.service.getById(this.connections.getClient(schema), id));
  }

  @Post()
  @RequirePermissions(S.create)
  async create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createFinancialCreditNoteSchema)) body: CreateFinancialCreditNoteDto,
  ): Promise<FinancialCreditNoteDto> {
    const note = await this.service.create(
      this.connections.getClient(schema),
      { ...body, lines: body.lines.map((line) => ({ ...line, amount: moneyFromDto(line.amount) })) },
      { actorUserId: user.sub },
    );
    return toDto(note);
  }

  /** No events.publish(): the service writes 'sales.financial_credit_note.posted' to the Outbox (§2.7). */
  @Post(':id/post')
  @RequirePermissions(S.invoicesPost)
  async post(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<FinancialCreditNoteDto> {
    return toDto(await this.service.post(this.connections.getClient(schema), id, { schema, actorUserId: user.sub }));
  }

  @AuditAction('sales', 'financial_credit_note', { table: 'financial_credit_notes', children: [{ table: 'financial_credit_note_allocations', parentKey: 'financial_credit_note_id', key: ['sales_invoice_id'], name: 'allocation' }] })
  @Post(':id/allocate')
  @RequirePermissions(S.invoicesPost)
  async allocate(
    @CurrentTenantSchema() schema: string,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(allocateFinancialCreditNoteSchema)) body: AllocateFinancialCreditNoteDto,
  ): Promise<FinancialCreditNoteDto> {
    const allocations = body.allocations.map((a) => ({ salesInvoiceId: a.salesInvoiceId, amount: moneyFromDto(a.amount) as Money }));
    return toDto(await this.service.allocate(this.connections.getClient(schema), id, allocations));
  }

  /** Voids a posted note: mirror entry on the void date, its invoices reopen. */
  @Post(':id/void')
  @RequirePermissions(S.cancel)
  async void(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(voidPaymentSchema)) body: VoidPaymentDto,
  ): Promise<FinancialCreditNoteDto> {
    return toDto(await this.service.void(this.connections.getClient(schema), id, body, { schema, actorUserId: user.sub }));
  }

  @AuditAction('sales', 'financial_credit_note', { table: 'financial_credit_notes' })
  @Post(':id/cancel')
  @RequirePermissions(S.cancel)
  async cancel(@CurrentTenantSchema() schema: string, @Param('id') id: string): Promise<FinancialCreditNoteDto> {
    return toDto(await this.service.cancel(this.connections.getClient(schema), id));
  }

  @AuditAction('sales', 'financial_credit_note', { table: 'financial_credit_notes' })
  @Delete(':id')
  @RequirePermissions(S.cancel)
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(@CurrentTenantSchema() schema: string, @Param('id') id: string): Promise<void> {
    await this.service.delete(this.connections.getClient(schema), id);
  }
}
