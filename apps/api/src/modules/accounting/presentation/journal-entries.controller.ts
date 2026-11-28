import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import {
  journalEntrySchema,
  journalEntryWithLinesSchema,
  createJournalEntrySchema,
  updateJournalEntrySchema,
  reverseJournalEntrySchema,
  listJournalEntriesQuerySchema,
  journalEntryListItemSchema,
  bulkPostJournalEntriesSchema,
  JOURNAL_ENTRIES_DEFAULT_PAGE_SIZE,
  type ListJournalEntriesQueryDto,
  type JournalEntryPageDto,
  type BulkPostJournalEntriesDto,
  type BulkPostJournalEntriesResultDto,
  type JournalEntryDto,
  type JournalEntryWithLinesDto,
  type CreateJournalEntryDto,
  type UpdateJournalEntryDto,
  type ReverseJournalEntryDto,
  type JournalLinePartyDto,
  type JournalLineRulesDto,
} from '@erp-platform/contracts';
import { rulesToDto } from '../application/services/journal-line-rules';
import type {
  JournalEntry,
  JournalEntryFilters,
  JournalEntryListItem,
  JournalEntryWithLines,
} from '../domain/journal-entry.entity';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { CurrentUser } from '../../../shared/auth/current-user.decorator';
import type { JwtAccessPayload } from '../../../shared/auth/jwt-payload.type';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { PlanFeatureGuard } from '../../../shared/auth/plan-feature.guard';
import { RequireAnyPermission, RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { RequireFeature } from '../../../shared/auth/require-feature.decorator';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { JournalEntriesService } from '../application/services/journal-entries.service';
import { AccountingEventPublisher } from '../infrastructure/events/accounting-event-publisher';
import { moneyToDto } from './money.mapper';
import { CheckDocumentDates } from '../../../shared/app-settings/document-date';
import { allowedBranchIds } from '../../../shared/branches/branch-access.interceptor';
import { formatArMessage } from '../../../shared/errors/error-messages.ar';
import { AuditedByEvents } from '../../../shared/audit/audit-changes.interceptor';

function entryToDto(entry: JournalEntry): JournalEntryDto {
  return journalEntrySchema.parse(entry);
}

function listItemToDto(entry: JournalEntryListItem) {
  return journalEntryListItemSchema.parse({ ...entry, totalAmount: moneyToDto(entry.totalAmount) });
}

function toFilters(query: ListJournalEntriesQueryDto): JournalEntryFilters {
  return {
    status: query.status,
    source: query.source,
    sourceType: query.sourceType,
    fromDate: query.fromDate,
    toDate: query.toDate,
    entryNumber: query.entryNumber,
    search: query.search,
    accountId: query.accountId,
    minAmountMinorUnits: query.minAmountMinorUnits !== undefined ? BigInt(query.minAmountMinorUnits) : undefined,
    maxAmountMinorUnits: query.maxAmountMinorUnits !== undefined ? BigInt(query.maxAmountMinorUnits) : undefined,
    branchId: query.branchId,
  };
}

function entryWithLinesToDto(entry: JournalEntryWithLines): JournalEntryWithLinesDto {
  return journalEntryWithLinesSchema.parse({
    ...entry,
    lines: entry.lines.map(({ parties, ...line }) => ({
      ...line,
      ...parties,
      debitAmount: moneyToDto(line.debitAmount),
      creditAmount: moneyToDto(line.creditAmount),
    })),
  });
}

/**
 * Journal Entries (CLAUDE.md §10 — step 5, Accounting, Stage 2). Manual
 * entries only. Gated behind PlanFeatureGuard (FEATURE_KEYS.ACCOUNTING)
 * — see ChartOfAccountsController's own comment.
 *
 * post()/cancel()/reverse() still publish through AccountingEventPublisher
 * (plain EventEmitter2), NOT the Outbox — unlike PurchaseInvoicesController's
 * post(), this is Accounting's own audit trail for its own entity, not an
 * integration event another module needs to reliably observe (see
 * AccountingEventPublisher's own class comment).
 */
@UseGuards(JwtAuthGuard, PermissionsGuard, PlanFeatureGuard)
@RequireAnyPermission('accounting.view', 'accounting.manage', 'accounting.periods')
@RequireFeature(FEATURE_KEYS.ACCOUNTING)
@AuditedByEvents('every write publishes an accounting.journal_entry event')
@Controller('journal-entries')
export class JournalEntriesController {
  constructor(
    private readonly service: JournalEntriesService,
    private readonly connections: TenantConnectionManager,
    private readonly events: AccountingEventPublisher,
  ) {}

  /**
   * With `limit` (and optional `offset`): one page, newest first, with the total count — what the
   * journal list uses. Without it: the whole filtered list as a plain array, the original shape
   * (the home / overview draft counters still call it that way).
   */
  @Get()
  async list(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(listJournalEntriesQuerySchema)) query: ListJournalEntriesQueryDto,
  ): Promise<JournalEntryDto[] | JournalEntryPageDto> {
    const db = this.connections.getClient(schema);
    // A paged answer isn't an array, so BranchAccessInterceptor can't trim it afterwards — filter here.
    const filters: JournalEntryFilters = { ...toFilters(query), allowedBranchIds: allowedBranchIds(user) };
    if (query.limit === undefined && query.offset === undefined) {
      const entries = await this.service.list(db, filters);
      return entries.map(entryToDto);
    }
    const page = await this.service.listPage(db, filters, {
      limit: query.limit ?? JOURNAL_ENTRIES_DEFAULT_PAGE_SIZE,
      offset: query.offset ?? 0,
    });
    return { items: page.items.map(listItemToDto), total: page.total, limit: page.limit, offset: page.offset };
  }

  /**
   * ترحيل المحدد — posts each draft with the single post's checks ('accounting.approve' when
   * approval applies, open period, balance). One failing doesn't stop the rest; every id gets
   * its own result.
   */
  @RequirePermissions('accounting.manage')
  @Post('bulk-post')
  @HttpCode(HttpStatus.OK)
  async bulkPost(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(bulkPostJournalEntriesSchema)) body: BulkPostJournalEntriesDto,
  ): Promise<BulkPostJournalEntriesResultDto> {
    const db = this.connections.getClient(schema);
    const outcomes = await this.service.bulkPost(db, body.ids, {
      canApprove: user.permissions.includes('accounting.approve'),
      allowedBranchIds: allowedBranchIds(user),
    });
    const results = outcomes.map((outcome) => {
      if (outcome.ok) {
        this.events.publish('journal_entry', 'posted', { schema, entityId: outcome.id, actorUserId: user.sub });
        return { id: outcome.id, ok: true, entryNumber: outcome.entry.entryNumber, code: null, message: null };
      }
      const code = outcome.error?.code ?? 'JOURNAL_ENTRY.BULK_POST_FAILED';
      return {
        id: outcome.id,
        ok: false,
        entryNumber: outcome.entryNumber,
        code,
        message: formatArMessage(code, outcome.error?.params ?? { entryNumber: outcome.entryNumber ?? '' }),
      };
    });
    const posted = results.filter((result) => result.ok).length;
    return { posted, failed: results.length - posted, results };
  }

  /** What a manual line on each special account must carry (migration 0132) — the editor's guide. */
  @Get('line-rules')
  async lineRules(@CurrentTenantSchema() schema: string): Promise<JournalLineRulesDto> {
    return rulesToDto(await this.service.lineRules(this.connections.getClient(schema)));
  }

  /**
   * The customers / suppliers / employees a manual line can name — served here so an accountant
   * doesn't also need Sales, Purchases or HR permissions just to pick one.
   */
  @Get('parties')
  async parties(@CurrentTenantSchema() schema: string, @Query('kind') kind?: string): Promise<JournalLinePartyDto[]> {
    const db = this.connections.getClient(schema);
    if (kind === 'employee') {
      const rows = await db
        .selectFrom('employees')
        .select(['id', 'code', 'full_name as name', 'phone', 'status'])
        .orderBy('full_name')
        .execute();
      return rows.map(({ status, ...row }) => ({ ...row, isActive: status !== 'terminated' }));
    }
    const table = kind === 'supplier' ? 'suppliers' : 'customers';
    return db.selectFrom(table).select(['id', 'code', 'name', 'phone', 'is_active as isActive']).orderBy('name').execute();
  }

  @Get(':id')
  async getById(@CurrentTenantSchema() schema: string, @Param('id') id: string): Promise<JournalEntryWithLinesDto> {
    const db = this.connections.getClient(schema);
    const entry = await this.service.getById(db, id);
    return entryWithLinesToDto(entry);
  }

  @RequirePermissions('accounting.manage')
  @Post()
  @CheckDocumentDates('entryDate')
  async create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createJournalEntrySchema)) body: CreateJournalEntryDto,
  ): Promise<JournalEntryWithLinesDto> {
    const db = this.connections.getClient(schema);
    const entry = await this.service.create(db, body);
    this.events.publish('journal_entry', 'created', { schema, entityId: entry.id, actorUserId: user.sub });
    return entryWithLinesToDto(entry);
  }

  @RequirePermissions('accounting.manage')
  @Patch(':id')
  @CheckDocumentDates('entryDate')
  async update(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updateJournalEntrySchema)) body: UpdateJournalEntryDto,
  ): Promise<JournalEntryWithLinesDto> {
    const db = this.connections.getClient(schema);
    const entry = await this.service.update(db, id, body);
    this.events.publish('journal_entry', 'updated', { schema, entityId: entry.id, actorUserId: user.sub });
    return entryWithLinesToDto(entry);
  }

  @RequirePermissions('accounting.manage')
  @Post(':id/post')
  async post(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<JournalEntryWithLinesDto> {
    const db = this.connections.getClient(schema);
    const entry = await this.service.post(db, id, { canApprove: user.permissions.includes('accounting.approve') });
    this.events.publish('journal_entry', 'posted', { schema, entityId: entry.id, actorUserId: user.sub });
    return entryWithLinesToDto(entry);
  }

  @RequirePermissions('accounting.manage')
  @Post(':id/cancel')
  async cancel(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<JournalEntryDto> {
    const db = this.connections.getClient(schema);
    const entry = await this.service.cancel(db, id);
    this.events.publish('journal_entry', 'cancelled', { schema, entityId: id, actorUserId: user.sub });
    return entryToDto(entry);
  }

  @RequirePermissions('accounting.manage')
  @Post(':id/reverse')
  async reverse(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(reverseJournalEntrySchema)) body: ReverseJournalEntryDto,
  ): Promise<JournalEntryWithLinesDto> {
    const db = this.connections.getClient(schema);
    const entry = await this.service.reverse(db, id, body);
    this.events.publish('journal_entry', 'reversed', {
      schema,
      entityId: entry.id,
      actorUserId: user.sub,
      metadata: { reversalOfEntryId: id },
    });
    return entryWithLinesToDto(entry);
  }

  @RequirePermissions('accounting.manage')
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<void> {
    const db = this.connections.getClient(schema);
    await this.service.delete(db, id);
    this.events.publish('journal_entry', 'deleted', { schema, entityId: id, actorUserId: user.sub });
  }
}
