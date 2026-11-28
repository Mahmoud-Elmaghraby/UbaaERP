import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Query, UseGuards } from '@nestjs/common';
import {
  allocateFinancialDebitNoteSchema,
  createFinancialDebitNoteSchema,
  financialDebitNoteRowSchema,
  financialDebitNoteSchema,
  voidPaymentSchema,
  type AllocateFinancialDebitNoteDto,
  type CreateFinancialDebitNoteDto,
  type FinancialDebitNoteDto,
  type FinancialDebitNoteRowDto,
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
import { PURCHASES_PERMISSIONS as S } from '../../../shared/auth/trade-permissions';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import {
  FinancialDebitNotesService,
  type FinancialDebitNote,
  type FinancialDebitNoteWithDetails,
} from '../application/services/financial-debit-notes.service';
import { moneyFromDto, moneyToDto } from './money.mapper';
import { AuditAction, AuditedByEvents } from '../../../shared/audit/audit-changes.interceptor';

function rowToDto(note: FinancialDebitNote): FinancialDebitNoteRowDto {
  return financialDebitNoteRowSchema.parse({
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

function toDto(note: FinancialDebitNoteWithDetails): FinancialDebitNoteDto {
  return financialDebitNoteSchema.parse({
    ...rowToDto(note),
    lines: note.lines.map((line) => ({ ...line, amount: moneyToDto(line.amount), netAmount: moneyToDto(line.netAmount) })),
    allocations: note.allocations.map((a) => ({ ...a, amount: moneyToDto(a.amount) })),
  });
}

/** إشعارات مدينة مالية (migration 0142) — supplier credit with no goods returned. */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@AuditedByEvents('create publishes, post / void write Outbox events; the other writes have @AuditAction')
@Controller('financial-debit-notes')
export class FinancialDebitNotesController {
  constructor(
    private readonly connections: TenantConnectionManager,
    private readonly service: FinancialDebitNotesService,
  ) {}

  @Get()
  @RequirePermissions(S.view)
  async list(
    @CurrentTenantSchema() schema: string,
    @Query('supplierId') supplierId?: string,
    @Query('status') status?: string,
    @Query('purchaseInvoiceId') purchaseInvoiceId?: string,
  ): Promise<FinancialDebitNoteRowDto[]> {
    const notes = await this.service.list(this.connections.getClient(schema), { supplierId, status, purchaseInvoiceId });
    return notes.map(rowToDto);
  }

  @Get(':id')
  @RequirePermissions(S.view)
  async get(@CurrentTenantSchema() schema: string, @Param('id') id: string): Promise<FinancialDebitNoteDto> {
    return toDto(await this.service.getById(this.connections.getClient(schema), id));
  }

  @Post()
  @RequirePermissions(S.create)
  async create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createFinancialDebitNoteSchema)) body: CreateFinancialDebitNoteDto,
  ): Promise<FinancialDebitNoteDto> {
    const note = await this.service.create(
      this.connections.getClient(schema),
      { ...body, lines: body.lines.map((line) => ({ ...line, amount: moneyFromDto(line.amount) })) },
      { actorUserId: user.sub },
    );
    return toDto(note);
  }

  /** No events.publish(): the service writes 'purchases.financial_debit_note.posted' to the Outbox (§2.7). */
  @Post(':id/post')
  @RequirePermissions(S.post)
  async post(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<FinancialDebitNoteDto> {
    return toDto(await this.service.post(this.connections.getClient(schema), id, { schema, actorUserId: user.sub }));
  }

  @AuditAction('purchases', 'financial_debit_note', { table: 'financial_debit_notes', children: [{ table: 'financial_debit_note_allocations', parentKey: 'financial_debit_note_id', key: ['purchase_invoice_id'], name: 'allocation' }] })
  @Post(':id/allocate')
  @RequirePermissions(S.post)
  async allocate(
    @CurrentTenantSchema() schema: string,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(allocateFinancialDebitNoteSchema)) body: AllocateFinancialDebitNoteDto,
  ): Promise<FinancialDebitNoteDto> {
    const allocations = body.allocations.map((a) => ({ purchaseInvoiceId: a.purchaseInvoiceId, amount: moneyFromDto(a.amount) as Money }));
    return toDto(await this.service.allocate(this.connections.getClient(schema), id, allocations));
  }

  /** Voids a posted note: mirror entry on the void date, its invoices are payable again. */
  @Post(':id/void')
  @RequirePermissions(S.cancel)
  async void(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(voidPaymentSchema)) body: VoidPaymentDto,
  ): Promise<FinancialDebitNoteDto> {
    return toDto(await this.service.void(this.connections.getClient(schema), id, body, { schema, actorUserId: user.sub }));
  }

  @AuditAction('purchases', 'financial_debit_note', { table: 'financial_debit_notes' })
  @Post(':id/cancel')
  @RequirePermissions(S.cancel)
  async cancel(@CurrentTenantSchema() schema: string, @Param('id') id: string): Promise<FinancialDebitNoteDto> {
    return toDto(await this.service.cancel(this.connections.getClient(schema), id));
  }

  @AuditAction('purchases', 'financial_debit_note', { table: 'financial_debit_notes' })
  @Delete(':id')
  @RequirePermissions(S.cancel)
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(@CurrentTenantSchema() schema: string, @Param('id') id: string): Promise<void> {
    await this.service.delete(this.connections.getClient(schema), id);
  }
}
