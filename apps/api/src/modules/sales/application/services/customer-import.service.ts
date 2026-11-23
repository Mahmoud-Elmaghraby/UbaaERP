import { Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { CustomerImportRequestDto, CustomerImportResultDto, CustomerImportRowDto, CustomerImportRowResultDto } from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { withTransaction } from '../../../../database/tenant/transaction.util';
import { DomainError, LEGACY_ERROR_CODE } from '../../../../shared/errors/domain-errors';
import { AR_MESSAGES, formatArMessage } from '../../../../shared/errors/error-messages.ar';
import { OutboxWriterService } from '../../../../shared/outbox/application/services/outbox-writer.service';
import { setOpeningBalance } from '../../../../shared/statements/party-statements';
import { TenantSettingsService } from '../../../settings/application/services/tenant-settings.service';
import { CustomerLedgerSource } from '../../infrastructure/statements/customer-ledger.source';
import type { CustomerType } from '../../domain/customer.entity';
import { BusinessRuleError } from '../errors';
import { CustomersService } from './customers.service';

export const CUSTOMER_IMPORT_MAX_ROWS = 5000;

class RowError extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
  }
}
class Rollback extends Error {}

const TYPES: Record<string, CustomerType> = {
  business: 'business',
  company: 'business',
  'شركه': 'business',
  'تاجر': 'business',
  'محل': 'business',
  individual: 'individual',
  'فرد': 'individual',
  'افراد': 'individual',
};
const BOOLEAN: Record<string, boolean> = { '1': true, '0': false, yes: true, no: false, true: true, false: false, 'نعم': true, 'لا': false, 'نشط': true, 'موقوف': false };

function westernDigits(value: string): string {
  return value
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, '.')
    .replace(/٬/g, ',');
}
function clean(value: string | null | undefined): string | null {
  const text = value?.toString().trim();
  return text ? text : null;
}
/** Arabic-spelling tolerant key (أ/إ/آ→ا, ة→ه, ى→ي, case, spaces). */
function nameKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[ً-ْ]/g, '')
    .replace(/\s+/g, ' ');
}
/** Signed minor units from "1,250.50" / "-300" / Arabic digits. */
function parseSignedMinor(value: string, field: string): bigint {
  const text = westernDigits(value).replace(/,/g, '').trim();
  const match = /^(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) throw new RowError(field, 'مبلغ غير صحيح');
  const minor = BigInt(match[2]!) * 100n + BigInt((match[3] ?? '').padEnd(2, '0'));
  return match[1] ? -minor : minor;
}

/**
 * Excel import of customers (gap #89): contact data, group, rep, price list, credit limit, payment
 * terms and the opening balance (+ = owes us, − = we owe him), matched by name (Arabic-spelling
 * tolerant) or the rep's code. Same shape as the product import: one transaction with a savepoint
 * per row, a dry run that executes everything and rolls back, all-or-nothing unless skipInvalid.
 * Opening balances go through the statements' setOpeningBalance, so Accounting books them the same
 * way as the customer screen does.
 */
@Injectable()
export class CustomerImportService {
  constructor(
    private readonly customers: CustomersService,
    private readonly tenantSettings: TenantSettingsService,
    private readonly ledger: CustomerLedgerSource,
    private readonly outbox: OutboxWriterService,
  ) {}

  async import(
    db: Kysely<TenantDatabase>,
    input: CustomerImportRequestDto,
    context: { schema: string; actorUserId: string | null },
  ): Promise<CustomerImportResultDto> {
    if (input.rows.length === 0) throw new BusinessRuleError('The file has no rows.', { code: 'CUSTOMER_IMPORT.EMPTY' });
    const hasOpening = input.rows.some((row) => clean(row.openingBalance));
    if (hasOpening && !input.openingDate) {
      throw new BusinessRuleError('Choose the opening balance date.', { code: 'CUSTOMER_IMPORT.OPENING_DATE_REQUIRED' });
    }
    const currency = (await this.tenantSettings.get(db)).currencyCode;
    const results: CustomerImportRowResultDto[] = [];
    let committed = false;
    try {
      await withTransaction(db, async (trx) => {
        const lookups = await this.lookups(trx);
        const seen = new Set<string>();
        for (const row of input.rows) {
          await sql`SAVEPOINT import_row`.execute(trx);
          const result: CustomerImportRowResultDto = { rowNumber: row.rowNumber, status: 'create', code: clean(row.code), name: clean(row.name), errors: [], customerId: null };
          try {
            const outcome = await this.importRow(trx, row, input, currency, lookups, seen, context);
            Object.assign(result, outcome);
            await sql`RELEASE SAVEPOINT import_row`.execute(trx);
          } catch (err) {
            await sql`ROLLBACK TO SAVEPOINT import_row`.execute(trx);
            await sql`RELEASE SAVEPOINT import_row`.execute(trx);
            result.status = 'error';
            result.errors.push(describe(err));
          }
          results.push(result);
        }
        const failed = results.some((r) => r.status === 'error');
        if (input.dryRun || (failed && !input.skipInvalid)) throw new Rollback();
        committed = true;
      });
    } catch (err) {
      if (!(err instanceof Rollback)) throw err;
    }
    return {
      dryRun: input.dryRun,
      committed,
      created: results.filter((r) => r.status === 'create').length,
      updated: results.filter((r) => r.status === 'update').length,
      failed: results.filter((r) => r.status === 'error').length,
      rows: results,
    };
  }

  private async importRow(
    trx: Kysely<TenantDatabase>,
    row: CustomerImportRowDto,
    input: CustomerImportRequestDto,
    currency: string,
    lookups: Awaited<ReturnType<CustomerImportService['lookups']>>,
    seen: Set<string>,
    context: { schema: string; actorUserId: string | null },
  ): Promise<Pick<CustomerImportRowResultDto, 'status' | 'code' | 'customerId'>> {
    const code = clean(row.code);
    const name = clean(row.name);
    if (code) {
      if (seen.has(code.toLowerCase())) throw new RowError('code', 'الكود مكرر داخل الملف');
      seen.add(code.toLowerCase());
    }
    const existing = code ? await trx.selectFrom('customers').select(['id', 'code']).where('code', '=', code).executeTakeFirst() : undefined;
    if (existing && input.mode === 'create') throw new RowError('code', 'يوجد عميل بنفس الكود بالفعل');
    if (!existing && !name) throw new RowError('name', 'اسم العميل مطلوب');

    const pick = <T>(field: keyof CustomerImportRowDto, map: Map<string, T>, message: string): T | undefined => {
      const text = clean(row[field] as string | null | undefined);
      if (!text) return undefined;
      const found = map.get(nameKey(text));
      if (found === undefined) throw new RowError(field, message);
      return found;
    };
    const customerGroupId = pick('group', lookups.groups, 'مجموعة العملاء دي مش موجودة');
    const salesRepId = pick('salesRep', lookups.reps, 'المندوب ده مش موجود (اكتب اسمه أو كوده)');
    const priceListId = pick('priceList', lookups.priceLists, 'قائمة الأسعار دي مش موجودة');
    const typeText = clean(row.customerType);
    const customerType = typeText ? TYPES[nameKey(typeText)] : undefined;
    if (typeText && !customerType) throw new RowError('customerType', 'النوع لازم يكون "شركة" أو "فرد"');
    const activeText = clean(row.isActive);
    const isActive = activeText ? BOOLEAN[nameKey(activeText)] : undefined;
    if (activeText && isActive === undefined) throw new RowError('isActive', 'الحالة لازم تكون "نعم" أو "لا"');
    const termsText = clean(row.paymentTermsDays);
    const paymentTermsDays = termsText ? Number(westernDigits(termsText)) : undefined;
    if (termsText && (!Number.isInteger(paymentTermsDays) || paymentTermsDays! < 0 || paymentTermsDays! > 3650)) {
      throw new RowError('paymentTermsDays', 'مدة السداد لازم تكون عدد أيام صحيح');
    }
    const limitText = clean(row.creditLimit);
    const creditLimitMinor = limitText ? parseSignedMinor(limitText, 'creditLimit') : undefined;
    if (creditLimitMinor !== undefined && creditLimitMinor < 0n) throw new RowError('creditLimit', 'حد الائتمان مينفعش يكون بالسالب');
    const emailText = clean(row.email);
    if (emailText && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailText)) throw new RowError('email', 'البريد الإلكتروني غير صحيح');
    const openingText = clean(row.openingBalance);
    const opening = openingText ? parseSignedMinor(openingText, 'openingBalance') : null;

    const fields = {
      ...(name ? { name } : {}),
      ...(customerType ? { customerType } : {}),
      ...(clean(row.contactPerson) ? { contactPerson: clean(row.contactPerson) } : {}),
      ...(emailText ? { email: emailText } : {}),
      ...(clean(row.phone) ? { phone: westernDigits(clean(row.phone)!) } : {}),
      ...(clean(row.address) ? { address: clean(row.address) } : {}),
      ...(clean(row.taxNumber) ? { taxNumber: westernDigits(clean(row.taxNumber)!) } : {}),
      ...(paymentTermsDays !== undefined ? { paymentTermsDays } : {}),
      ...(customerGroupId !== undefined ? { customerGroupId } : {}),
      ...(salesRepId !== undefined ? { salesRepId } : {}),
      ...(priceListId !== undefined ? { priceListId } : {}),
      ...(creditLimitMinor !== undefined ? { creditLimitMinor: creditLimitMinor === 0n ? null : creditLimitMinor } : {}),
      ...(isActive !== undefined ? { isActive } : {}),
      ...(clean(row.notes) ? { notes: clean(row.notes) } : {}),
    };
    let customerId: string;
    let customerCode: string;
    let status: 'create' | 'update';
    if (existing) {
      const updated = await this.customers.update(trx, existing.id, fields);
      customerId = updated.id;
      customerCode = updated.code;
      status = 'update';
    } else {
      const created = await this.customers.create(trx, { ...fields, name: name!, ...(code ? { code } : {}), defaultCurrency: currency });
      customerId = created.id;
      customerCode = created.code;
      status = 'create';
    }
    if (opening !== null) {
      await setOpeningBalance(trx, this.ledger, this.outbox, context, customerId, {
        amount: { amountMinorUnits: (opening < 0n ? -opening : opening).toString(), currency },
        side: opening < 0n ? 'we_owe' : 'owes_us',
        date: input.openingDate!,
      });
    }
    return { status, code: customerCode, customerId };
  }

  private async lookups(trx: Kysely<TenantDatabase>) {
    const [groups, reps, priceLists] = await Promise.all([
      trx.selectFrom('customer_groups').select(['id', 'name']).where('is_active', '=', true).execute(),
      trx.selectFrom('sales_reps').select(['id', 'name', 'code']).execute(),
      trx.selectFrom('price_lists').select(['id', 'name']).where('is_active', '=', true).execute(),
    ]);
    const repMap = new Map<string, string>();
    for (const rep of reps) {
      repMap.set(nameKey(rep.name), rep.id);
      repMap.set(nameKey(rep.code), rep.id);
    }
    return {
      groups: new Map(groups.map((g) => [nameKey(g.name), g.id])),
      reps: repMap,
      priceLists: new Map(priceLists.map((p) => [nameKey(p.name), p.id])),
    };
  }
}

function describe(err: unknown): { field: string; message: string } {
  if (err instanceof RowError) return { field: err.field, message: err.message };
  if (err instanceof DomainError && err.code !== LEGACY_ERROR_CODE && AR_MESSAGES[err.code]) {
    return { field: '', message: formatArMessage(err.code, err.params) };
  }
  return { field: '', message: err instanceof Error ? err.message : String(err) };
}
