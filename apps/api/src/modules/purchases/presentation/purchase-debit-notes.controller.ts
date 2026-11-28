import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import {
  purchaseDebitNoteSchema,
  purchaseDebitNotesQuerySchema,
  purchaseDebitNoteWithLinesSchema,
  type PurchaseDebitNoteDto,
  type PurchaseDebitNotesQueryDto,
  type PurchaseDebitNoteWithLinesDto,
} from '@erp-platform/contracts';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { PURCHASES_PERMISSIONS as PU } from '../../../shared/auth/trade-permissions';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { documentPageQuerySchema, LIST_PAGE_DEFAULT_SIZE, type DocumentPageDto, type DocumentPageQueryDto, type PurchaseDebitNoteRegisterRowDto } from '@erp-platform/contracts';
import { listScopeOf } from '../../../shared/list-scope/list-scope';
import { documentFiltersOf, requestedPage } from '../../../shared/list-scope/paged-documents';
import { PurchaseInvoiceRegisterService } from '../application/services/purchase-invoice-register.service';
import { CurrentUser } from '../../../shared/auth/current-user.decorator';
import type { JwtAccessPayload } from '../../../shared/auth/jwt-payload.type';
import { totalsToDto } from '../../../shared/taxes/line-tax-snapshot';
import {
  PurchaseDebitNotesService,
  type DebitNoteRecord,
} from '../application/services/purchase-debit-notes.service';
import { moneyToDto } from './money.mapper';

function noteToDto(note: DebitNoteRecord): PurchaseDebitNoteDto {
  return purchaseDebitNoteSchema.parse({ ...note, totalAmount: totalsToDto(note.totals).totalAmount });
}

function noteWithLinesToDto(note: DebitNoteRecord): PurchaseDebitNoteWithLinesDto {
  const { totals, ...header } = note;
  return purchaseDebitNoteWithLinesSchema.parse({
    ...header,
    ...totalsToDto(totals),
    lines: note.lines.map((line) => ({ ...line, netAmount: moneyToDto(line.netAmount) })),
  });
}

/**
 * Read-only — a debit note is always issued by PurchaseReturnsService.confirm() for the
 * invoiced part of a return; there is nothing to create, edit or delete here. No
 * PlanFeatureGuard, like the sales credit notes it mirrors.
 */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('purchase-debit-notes')
export class PurchaseDebitNotesController {
  constructor(
    private readonly service: PurchaseDebitNotesService,
    private readonly purchaseRegister: PurchaseInvoiceRegisterService,
    private readonly connections: TenantConnectionManager,
  ) {}

  /**
   * Debit notes of both kinds — return and financial — one page of the merged list (gap #59): kind tab (`status` =
   * 'return' / 'financial'), supplier, dates, branch, search, with totals of the whole result; branch limits in SQL.
   */
  @Get('register')
  @RequirePermissions(PU.view)
  async register(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(documentPageQuerySchema)) query: DocumentPageQueryDto,
  ): Promise<DocumentPageDto<PurchaseDebitNoteRegisterRowDto>> {
    const db = this.connections.getClient(schema);
    const paging = requestedPage(query, LIST_PAGE_DEFAULT_SIZE) ?? { limit: LIST_PAGE_DEFAULT_SIZE, offset: 0 };
    return this.purchaseRegister.debitNotePage(db, documentFiltersOf(query), await listScopeOf(db, user), paging);
  }

  @Get()
  @RequirePermissions(PU.view)
  async list(
    @CurrentTenantSchema() schema: string,
    @Query(new ZodValidationPipe(purchaseDebitNotesQuerySchema)) query: PurchaseDebitNotesQueryDto,
  ): Promise<PurchaseDebitNoteDto[]> {
    const notes = await this.service.list(this.connections.getClient(schema), query);
    return notes.map(noteToDto);
  }

  @Get(':id')
  @RequirePermissions(PU.view)
  async getById(
    @CurrentTenantSchema() schema: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<PurchaseDebitNoteWithLinesDto> {
    return noteWithLinesToDto(await this.service.getById(this.connections.getClient(schema), id));
  }
}
