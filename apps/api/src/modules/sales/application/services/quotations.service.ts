import { withTransaction } from '../../../../database/tenant/transaction.util';
import { Inject, Injectable } from '@nestjs/common';
import type { Money } from '@erp-platform/shared-kernel';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { QUOTATION_REPOSITORY, type QuotationRepository } from '../ports/quotation.repository';
import { QUOTATION_LINE_REPOSITORY, type QuotationLineRepository } from '../ports/quotation-line.repository';
import { CUSTOMER_REPOSITORY, type CustomerRepository } from '../ports/customer.repository';
import {
  assertSingleCurrency,
  calculateQuotationTotal,
  type Quotation,
  type QuotationWithLines,
  type QuotationStatus,
  type CreateQuotationInput,
  type UpdateQuotationInput,
} from '../../domain/quotation.entity';
import { BusinessRuleError } from '../errors';
import { entityNotFound } from '../../../../shared/errors/entity-errors';
import { NumberingSequencesService } from '../../../settings/application/services/numbering-sequences.service';
import { TenantSettingsService } from '../../../settings/application/services/tenant-settings.service';
import { FeatureAvailabilityService } from '../../../../shared/plans/feature-availability.service';
import { FEATURE_KEYS } from '../../../../shared/plans/feature-catalog';
import { assertCurrencyAllowedForTenant } from '../../../../shared/plans/currency-gate';
import { ProductUnitResolver } from '../../../../shared/catalog/product-unit-resolver';
import type { DocumentPage, DocumentPageFilters } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';

@Injectable()
export class QuotationsService {
  constructor(
    @Inject(QUOTATION_REPOSITORY) private readonly quotations: QuotationRepository,
    @Inject(QUOTATION_LINE_REPOSITORY) private readonly lines: QuotationLineRepository,
    @Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
    private readonly numberingSequences: NumberingSequencesService,
    private readonly tenantSettings: TenantSettingsService,
    private readonly featureAvailability: FeatureAvailabilityService,
    private readonly unitResolver: ProductUnitResolver,
  ) {}

  /** Shared by create()/update() — see currency-gate.ts's own comment. */
  private async assertCurrencyAllowed(
    db: Kysely<TenantDatabase>,
    schema: string,
    lineCurrency: string,
    errorCode: string,
  ): Promise<void> {
    const tenantCurrency = (await this.tenantSettings.get(db)).currencyCode;
    const multiCurrencyEnabled = await this.featureAvailability.isEnabled(db, schema, FEATURE_KEYS.MULTI_CURRENCY);
    try {
      assertCurrencyAllowedForTenant(lineCurrency, tenantCurrency, multiCurrencyEnabled);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new BusinessRuleError(message, { code: errorCode, params: { currency: lineCurrency, tenantCurrency } });
    }
  }

  list(db: Kysely<TenantDatabase>): Promise<Quotation[]> {
    return this.quotations.list(db);
  }

  /** The list plus each quotation's total — all lines read in one query. */
  async listWithTotals(db: Kysely<TenantDatabase>): Promise<(Quotation & { totalAmount: Money | null })[]> {
    return this.withTotals(db, await this.quotations.list(db));
  }

  /** One page of the list (gap #59), each row with its total — only the page's lines are read. */
  async page(
    db: Kysely<TenantDatabase>,
    filters: DocumentPageFilters,
    scope: ListScope,
    page: { limit: number; offset: number },
  ): Promise<DocumentPage<Quotation & { customerName: string; totalAmount: Money | null }>> {
    const result = await this.quotations.listPage(db, filters, scope, page);
    return { ...result, rows: await this.withTotals(db, result.rows) };
  }

  private async withTotals<T extends Quotation>(db: Kysely<TenantDatabase>, quotations: T[]): Promise<(T & { totalAmount: Money | null })[]> {
    const lines = await this.lines.listByQuotationIds(db, quotations.map((q) => q.id));
    const byQuotation = new Map<string, typeof lines>();
    for (const line of lines) {
      const bucket = byQuotation.get(line.quotationId);
      if (bucket) bucket.push(line);
      else byQuotation.set(line.quotationId, [line]);
    }
    return quotations.map((quotation) => {
      const own = byQuotation.get(quotation.id);
      return { ...quotation, totalAmount: own?.length ? calculateQuotationTotal(own) : null };
    });
  }

  async getById(db: Kysely<TenantDatabase>, id: string): Promise<QuotationWithLines> {
    const quotation = await this.quotations.findById(db, id);
    if (!quotation) throw entityNotFound('QUOTATION', id);
    const lines = await this.lines.listByQuotationId(db, id);
    return { ...quotation, lines, totalAmount: calculateQuotationTotal(lines) };
  }

  async create(
    db: Kysely<TenantDatabase>,
    input: CreateQuotationInput,
    schema: string,
  ): Promise<QuotationWithLines> {
    if (input.lines.length === 0) {
      throw new BusinessRuleError('A quotation must have at least one line.', {
        code: 'QUOTATION.AT_LEAST_ONE_LINE_REQUIRED',
      });
    }
    try {
      assertSingleCurrency(input.lines);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new BusinessRuleError(message, { code: 'QUOTATION.MULTIPLE_CURRENCIES', params: { reason: message } });
    }
    await this.assertCurrencyAllowed(
      db,
      schema,
      input.lines[0]!.unitPrice.currency,
      'QUOTATION.MULTI_CURRENCY_DISABLED',
    );

    const customer = await this.customers.findById(db, input.customerId);
    if (!customer) throw entityNotFound('CUSTOMER', input.customerId);

    let allocated;
    try {
      allocated = await this.numberingSequences.allocateNext(db, 'quotation', null);
    } catch {
      throw new BusinessRuleError(
        'No numbering sequence configured for quotations yet. ' +
          'Create one for document type "quotation" via Settings → Numbering Sequences first.',
        { code: 'QUOTATION.NO_NUMBERING_SEQUENCE' },
      );
    }

    const linesWithUnits = await this.unitResolver.resolve(db, input.lines);
    return withTransaction(db, async (trx) => {
      const quotation = await this.quotations.create(trx, {
        branchId: input.branchId ?? null,
        quotationNumber: allocated.formatted,
        customerId: input.customerId,
        validUntilDate: input.validUntilDate ?? null,
        notes: input.notes ?? null,
        customFields: input.customFields ?? {},
      });

      const createdLines = [];
      for (const line of linesWithUnits) {
        createdLines.push(await this.lines.create(trx, quotation.id, line));
      }

      return { ...quotation, lines: createdLines, totalAmount: calculateQuotationTotal(createdLines) };
    });
  }

  async update(
    db: Kysely<TenantDatabase>,
    id: string,
    input: UpdateQuotationInput,
    schema: string,
  ): Promise<QuotationWithLines> {
    const existing = await this.quotations.findById(db, id);
    if (!existing) throw entityNotFound('QUOTATION', id);
    if (existing.status !== 'draft') {
      throw new BusinessRuleError(`Quotation "${id}" is "${existing.status}" and can no longer be edited.`, {
        code: 'QUOTATION.NOT_EDITABLE',
        params: { id, status: existing.status },
      });
    }
    if (input.lines !== undefined) {
      if (input.lines.length === 0) {
        throw new BusinessRuleError('A quotation must have at least one line.', {
          code: 'QUOTATION.AT_LEAST_ONE_LINE_REQUIRED',
        });
      }
      try {
        assertSingleCurrency(input.lines);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        throw new BusinessRuleError(message, { code: 'QUOTATION.MULTIPLE_CURRENCIES', params: { reason: message } });
      }
      await this.assertCurrencyAllowed(
        db,
        schema,
        input.lines[0]!.unitPrice.currency,
        'QUOTATION.MULTI_CURRENCY_DISABLED',
      );
    }

    const newLines = input.lines !== undefined ? await this.unitResolver.resolve(db, input.lines) : undefined;
    return withTransaction(db, async (trx) => {
      const updated = await this.quotations.update(trx, id, {
        validUntilDate: input.validUntilDate,
        notes: input.notes,
        customFields: input.customFields,
      });
      if (!updated) throw entityNotFound('QUOTATION', id);

      let lines = await this.lines.listByQuotationId(trx, id);
      if (newLines !== undefined) {
        await this.lines.deleteByQuotationId(trx, id);
        lines = [];
        for (const line of newLines) lines.push(await this.lines.create(trx, id, line));
      }

      return { ...updated, lines, totalAmount: calculateQuotationTotal(lines) };
    });
  }

  private async transitionStatus(
    db: Kysely<TenantDatabase>,
    id: string,
    from: QuotationStatus[],
    to: QuotationStatus,
  ): Promise<Quotation> {
    const existing = await this.quotations.findById(db, id);
    if (!existing) throw entityNotFound('QUOTATION', id);
    if (!from.includes(existing.status)) {
      throw new BusinessRuleError(
        `Cannot move quotation "${id}" to "${to}" from its current status "${existing.status}" ` +
          `(expected one of: ${from.join(', ')}).`,
        {
          code: 'QUOTATION.INVALID_STATUS_TRANSITION',
          params: { id, to, from: existing.status, expected: from.join(', ') },
        },
      );
    }
    const updated = await this.quotations.updateStatus(db, id, to);
    if (!updated) throw entityNotFound('QUOTATION', id);
    return updated;
  }

  send(db: Kysely<TenantDatabase>, id: string): Promise<Quotation> {
    return this.transitionStatus(db, id, ['draft'], 'sent');
  }

  accept(db: Kysely<TenantDatabase>, id: string): Promise<Quotation> {
    return this.transitionStatus(db, id, ['sent'], 'accepted');
  }

  reject(db: Kysely<TenantDatabase>, id: string): Promise<Quotation> {
    return this.transitionStatus(db, id, ['sent'], 'rejected');
  }

  cancel(db: Kysely<TenantDatabase>, id: string): Promise<Quotation> {
    return this.transitionStatus(db, id, ['draft', 'sent'], 'cancelled');
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<void> {
    const existing = await this.quotations.findById(db, id);
    if (!existing) throw entityNotFound('QUOTATION', id);
    if (existing.status !== 'draft' && existing.status !== 'cancelled') {
      throw new BusinessRuleError(`Quotation "${id}" is "${existing.status}" and cannot be deleted.`, {
        code: 'QUOTATION.NOT_DELETABLE',
        params: { id, status: existing.status },
      });
    }
    await this.quotations.delete(db, id);
  }
}
