import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import {
  supplierSchema,
  createSupplierSchema,
  updateSupplierSchema,
  type SupplierDto,
  type CreateSupplierDto,
  type UpdateSupplierDto,
} from '@erp-platform/contracts';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { CurrentUser } from '../../../shared/auth/current-user.decorator';
import type { JwtAccessPayload } from '../../../shared/auth/jwt-payload.type';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { PURCHASES_PERMISSIONS as PU } from '../../../shared/auth/trade-permissions';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { documentPageQuerySchema, LIST_PAGE_DEFAULT_SIZE, type DocumentPageDto, type DocumentPageQueryDto } from '@erp-platform/contracts';
import { listScopeOf } from '../../../shared/list-scope/list-scope';
import { documentFiltersOf, requestedPage, toDocumentPageDto } from '../../../shared/list-scope/paged-documents';
import { SuppliersService } from '../application/services/suppliers.service';
import { SupplierLedgerSource } from '../infrastructure/statements/supplier-ledger.source';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { PurchasesEventPublisher } from '../infrastructure/events/purchases-event-publisher';
import { AuditChanges } from '../../../shared/audit/audit-changes.interceptor';

/**
 * No PlanFeatureGuard: intentionally excluded — Suppliers is master data
 * every Purchases plan needs, not one of the 4 optional document-chain
 * steps PlanFeatureGuard actually gates (RFQ, Supplier Quotations,
 * Purchase Orders, Goods Receipts — see feature-catalog.ts). This
 * replaces an earlier comment calling this an open gap before the
 * Plan/PlanFeature model existed; the model exists now and this
 * controller was deliberately left out of its scope.
 */
@UseGuards(JwtAuthGuard, PermissionsGuard)
@AuditChanges('purchases', 'supplier', { table: 'suppliers' })
@Controller('suppliers')
export class SuppliersController {
  constructor(
    private readonly service: SuppliersService,
    private readonly connections: TenantConnectionManager,
    private readonly events: PurchasesEventPublisher,
    private readonly ledger: SupplierLedgerSource,
  ) {}

  /** Each supplier's balance in its own currency — only the given suppliers' entries are read (gap #59). */
  private async supplierBalances(db: Kysely<TenantDatabase>, suppliers: { id: string; defaultCurrency: string }[]): Promise<Map<string, bigint>> {
    const currencyOf = new Map(suppliers.map((s) => [s.id, s.defaultCurrency]));
    const balances = new Map<string, bigint>(suppliers.map((s) => [s.id, 0n]));
    if (suppliers.length === 0) return balances;
    for (const entry of await this.ledger.listEntries(db, [...currencyOf.keys()])) {
      if (entry.currency !== currencyOf.get(entry.partyId)) continue;
      balances.set(entry.partyId, (balances.get(entry.partyId) ?? 0n) + entry.amountMinor);
    }
    return balances;
  }

  @Get()
  @RequirePermissions(PU.view)
  async list(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(documentPageQuerySchema)) pageQuery: DocumentPageQueryDto,
  ): Promise<SupplierDto[] | DocumentPageDto<SupplierDto>> {
    const paging = requestedPage(pageQuery, LIST_PAGE_DEFAULT_SIZE);
    if (paging) {
      const db = this.connections.getClient(schema);
      const page = await this.service.page(db, { ...documentFiltersOf(pageQuery), partyId: undefined }, await listScopeOf(db, user), paging);
      const balances = await this.supplierBalances(db, page.rows);
      return toDocumentPageDto(
        page,
        page.rows.map((supplier) => supplierSchema.parse({ ...supplier, balanceMinorUnits: (balances.get(supplier.id) ?? 0n).toString() })),
        paging,
      );
    }
    const db = this.connections.getClient(schema);
    const suppliers = await this.service.list(db);
    return suppliers.map((s) => supplierSchema.parse(s));
  }

  @Get(':id')
  @RequirePermissions(PU.view)
  async getById(@CurrentTenantSchema() schema: string, @Param('id') id: string): Promise<SupplierDto> {
    const db = this.connections.getClient(schema);
    const supplier = await this.service.getById(db, id);
    return supplierSchema.parse(supplier);
  }

  @Post()
  @RequirePermissions(PU.create)
  async create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createSupplierSchema)) body: CreateSupplierDto,
  ): Promise<SupplierDto> {
    const db = this.connections.getClient(schema);
    const supplier = await this.service.create(db, body);
    return supplierSchema.parse(supplier);
  }

  @Patch(':id')
  @RequirePermissions(PU.create)
  async update(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updateSupplierSchema)) body: UpdateSupplierDto,
  ): Promise<SupplierDto> {
    const db = this.connections.getClient(schema);
    const supplier = await this.service.update(db, id, body);
    return supplierSchema.parse(supplier);
  }

  @Delete(':id')
  @RequirePermissions(PU.cancel)
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<void> {
    const db = this.connections.getClient(schema);
    await this.service.delete(db, id);
  }
}
