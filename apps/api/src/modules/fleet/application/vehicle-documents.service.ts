import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import type {
  CreateVehicleDocumentDto,
  FleetPaymentMethodDto,
  RenewVehicleDocumentDto,
  VoidFleetCostDto,
  UpdateVehicleDocumentDto,
  VehicleDocumentDto,
  VehicleDocumentKindDto,
  VehicleDocumentQueryDto,
} from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { withTransaction } from '../../../database/tenant/transaction.util';
import { BusinessRuleError } from '../../../shared/errors/domain-errors';
import { entityNotFound } from '../../../shared/errors/entity-errors';
import { localIsoDate } from '../../../shared/time/local-date';
import { assertDocumentDate, toIsoDay } from '../../../shared/time/document-date-guard';
import { pageDocuments, type DocumentListSpec, type DocumentPage } from '../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../shared/list-scope/list-scope';
import { documentStatus } from '../domain/fleet-due';
import { FleetMoneyService, voidDateFor, type FleetActor } from './fleet-money.service';

const KIND_LABELS: Record<VehicleDocumentKindDto, string> = {
  traffic_licence: 'رخصة تسيير',
  insurance: 'تأمين',
  inspection: 'فحص',
  driver_licence: 'رخصة قيادة',
  other: 'وثيقة',
};

/** A renewal's payment as entered (create / renew). */
interface DocumentPayment {
  costMinorUnits: string;
  paymentMethod: FleetPaymentMethodDto;
  treasuryId?: string | null;
  supplierId?: string | null;
  paidDate?: string | null;
}

/**
 * Renewals of the fleet (migration 0160): a vehicle's traffic licence, insurance, inspection and other papers,
 * and a driver's licence (held by an employee or a named person). Renewing adds a new row and marks the old one
 * renewed, so the history of every licence stays; only the current row raises alerts.
 *
 * Migration 0161: a renewal carries its cost and how it was paid — from a treasury or on a supplier's account (the
 * traffic department, the insurer) — posted at once through 'fleet.cost.posted': Dr the licences item (the
 * vehicle's cost centre) / Cr the treasury or payables naming the supplier. The payment is locked once entered;
 * a mistake is undone by voiding the payment (mirror entry), after which the row can be deleted or corrected.
 */
@Injectable()
export class VehicleDocumentsService {
  constructor(private readonly money: FleetMoneyService) {}

  async list(db: Kysely<TenantDatabase>, query: VehicleDocumentQueryDto): Promise<VehicleDocumentDto[]> {
    let q = baseQuery(db);
    if (query.vehicleId) q = q.where('d.vehicle_id', '=', query.vehicleId);
    if (query.kind) q = q.where('d.kind', '=', query.kind);
    if (!query.includeRenewed) q = q.where('d.renewed_by_id', 'is', null);
    const rows = await q.orderBy('d.expiry_date').orderBy('d.created_at', 'desc').execute();
    const today = localIsoDate();
    return rows.map((row) => toDto(row, today));
  }

  /**
   * One page of the renewals (gap #59), soonest expiry first: tab = valid / due soon / expired / renewed (the same
   * rule as documentStatus(), in SQL) or `current` (not renewed); vehicle, kind, expiry date, search. Renewals
   * carry no branch — the list was never branch-limited.
   */
  async page(
    db: Kysely<TenantDatabase>,
    query: VehicleDocumentQueryDto,
    scope: ListScope,
    paging: { limit: number; offset: number },
  ): Promise<DocumentPage<VehicleDocumentDto>> {
    const today = localIsoDate();
    const narrow: RawBuilder<boolean>[] = [];
    if (query.vehicleId) narrow.push(sql<boolean>`d.vehicle_id = ${query.vehicleId}::uuid`);
    if (query.kind) narrow.push(sql<boolean>`d.kind = ${query.kind}`);
    const result = await pageDocuments<DocumentRow>(
      db,
      documentList(today),
      {
        status: query.status,
        fromDate: query.fromDate,
        toDate: query.toDate,
        q: query.q,
        extra: query.current ? [sql<boolean>`${sql.raw(CURRENT)}`] : [],
        narrow,
      },
      scope,
      paging,
    );
    return { ...result, rows: result.rows.map((row) => toDto(row, today)) };
  }

  async getById(db: Kysely<TenantDatabase>, id: string): Promise<VehicleDocumentDto> {
    const row = await baseQuery(db).where('d.id', '=', id).executeTakeFirst();
    if (!row) throw entityNotFound('VEHICLE_DOCUMENT', id);
    return toDto(row, localIsoDate());
  }

  async create(db: Kysely<TenantDatabase>, input: CreateVehicleDocumentDto, actor: FleetActor): Promise<VehicleDocumentDto> {
    const actorUserId = actor.userId;
    if (!input.vehicleId && !input.employeeId && !input.holderName) {
      throw new BusinessRuleError('A document belongs to a vehicle or a person.', { code: 'FLEET.DOCUMENT_HOLDER_REQUIRED' });
    }
    if (input.vehicleId) {
      const vehicle = await db.selectFrom('vehicles').select('id').where('id', '=', input.vehicleId).executeTakeFirst();
      if (!vehicle) throw entityNotFound('VEHICLE', input.vehicleId);
    }
    if (input.employeeId) {
      const employee = await db.selectFrom('employees').select('id').where('id', '=', input.employeeId).executeTakeFirst();
      if (!employee) throw entityNotFound('EMPLOYEE', input.employeeId);
    }
    const id = randomUUID();
    await withTransaction(db, async (trx) => {
      await trx
        .insertInto('vehicle_documents')
        .values({
          id,
          vehicle_id: input.vehicleId ?? null,
          employee_id: input.employeeId ?? null,
          holder_name: input.employeeId ? null : (input.holderName ?? null),
          kind: input.kind,
          title: input.title ?? null,
          document_number: input.documentNumber ?? null,
          issuer: input.issuer ?? null,
          start_date: input.startDate ?? null,
          expiry_date: input.expiryDate,
          remind_days: input.remindDays,
          notes: input.notes ?? null,
          created_by: actorUserId,
        })
        .execute();
      await this.recordPayment(trx, id, input, actor);
    });
    return this.getById(db, id);
  }

  async update(db: Kysely<TenantDatabase>, id: string, input: UpdateVehicleDocumentDto): Promise<VehicleDocumentDto> {
    const existing = await db.selectFrom('vehicle_documents').select(['id', 'renewed_by_id']).where('id', '=', id).executeTakeFirst();
    if (!existing) throw entityNotFound('VEHICLE_DOCUMENT', id);
    if (existing.renewed_by_id) throw new BusinessRuleError('A renewed document is history.', { code: 'FLEET.DOCUMENT_RENEWED' });
    await db
      .updateTable('vehicle_documents')
      .set({
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.documentNumber !== undefined ? { document_number: input.documentNumber } : {}),
        ...(input.issuer !== undefined ? { issuer: input.issuer } : {}),
        ...(input.startDate !== undefined ? { start_date: input.startDate } : {}),
        ...(input.expiryDate !== undefined ? { expiry_date: input.expiryDate } : {}),
        ...(input.remindDays !== undefined ? { remind_days: input.remindDays } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .execute();
    return this.getById(db, id);
  }

  /** A new row for the same vehicle / holder / kind; the old one is marked renewed by it. */
  async renew(db: Kysely<TenantDatabase>, id: string, input: RenewVehicleDocumentDto, actor: FleetActor): Promise<VehicleDocumentDto> {
    const actorUserId = actor.userId;
    const newId = randomUUID();
    await withTransaction(db, async (trx) => {
      const old = await trx.selectFrom('vehicle_documents').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!old) throw entityNotFound('VEHICLE_DOCUMENT', id);
      if (old.renewed_by_id) throw new BusinessRuleError('Already renewed.', { code: 'FLEET.DOCUMENT_RENEWED' });
      await trx
        .insertInto('vehicle_documents')
        .values({
          id: newId,
          vehicle_id: old.vehicle_id,
          employee_id: old.employee_id,
          holder_name: old.holder_name,
          kind: old.kind,
          title: input.title !== undefined ? input.title : old.title,
          document_number: input.documentNumber ?? null,
          issuer: input.issuer !== undefined ? input.issuer : old.issuer,
          start_date: input.startDate ?? null,
          expiry_date: input.expiryDate,
          remind_days: input.remindDays,
          notes: input.notes ?? null,
          created_by: actorUserId,
        })
        .execute();
      await trx.updateTable('vehicle_documents').set({ renewed_by_id: newId, updated_at: new Date() }).where('id', '=', id).execute();
      await this.recordPayment(trx, newId, input, actor);
    });
    return this.getById(db, newId);
  }

  /** Undoes a renewal's payment: the mirror entry on the void date; the row stays (as unpaid history). */
  async voidPayment(db: Kysely<TenantDatabase>, id: string, input: VoidFleetCostDto, actor: FleetActor): Promise<VehicleDocumentDto> {
    await withTransaction(db, async (trx) => {
      const row = await trx
        .selectFrom('vehicle_documents')
        .select(['id', 'kind', 'document_number', 'payment_method', 'treasury_id', 'paid_date', 'payment_voided_at'])
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (!row) throw entityNotFound('VEHICLE_DOCUMENT', id);
      if (row.payment_method === 'none' || row.payment_voided_at) {
        throw new BusinessRuleError('No payment to void.', { code: 'FLEET.DOCUMENT_NOT_PAID' });
      }
      const voidDate = voidDateFor(toIsoDay(row.paid_date), input.date, localIsoDate());
      await assertDocumentDate(trx, voidDate, { future: true });
      if (row.treasury_id) await this.money.assertCanUndoTreasury(trx, row.treasury_id, actor);
      await trx
        .updateTable('vehicle_documents')
        .set({ payment_void_date: voidDate, payment_void_reason: input.reason, payment_voided_by: actor.userId, payment_voided_at: new Date(), updated_at: new Date() })
        .where('id', '=', id)
        .execute();
      await this.money.writeVoided(trx, actor, id, { document: 'document', number: documentLabel(row.kind, row.document_number), voidDate, reason: input.reason });
    });
    return this.getById(db, id);
  }

  /** The payment entered with a new row: checked, stored on the row and posted through the outbox. */
  private async recordPayment(trx: Kysely<TenantDatabase>, id: string, input: DocumentPayment, actor: FleetActor): Promise<void> {
    const cost = BigInt(input.costMinorUnits ?? '0');
    const method = input.paymentMethod ?? 'none';
    const currency = await this.money.companyCurrency(trx);
    if (method === 'none') {
      if (cost > 0n) await trx.updateTable('vehicle_documents').set({ cost_minor: cost.toString(), currency }).where('id', '=', id).execute();
      return;
    }
    if (cost <= 0n) throw new BusinessRuleError('A paid record needs an amount.', { code: 'FLEET.PAYMENT_NEEDS_AMOUNT' });
    const doc = await trx
      .selectFrom('vehicle_documents as d')
      .leftJoin('vehicles as v', 'v.id', 'd.vehicle_id')
      .select(['d.kind', 'd.document_number', 'd.start_date', 'd.holder_name', 'v.plate_number', 'v.cost_center_id', 'v.branch_id', 'v.status'])
      .where('d.id', '=', id)
      .executeTakeFirstOrThrow();
    const paidDate = input.paidDate ?? (doc.start_date ? toIsoDay(doc.start_date) : localIsoDate());
    await assertDocumentDate(trx, paidDate, { future: true });
    const category = await this.money.category(trx, 'licence');
    let treasury: Awaited<ReturnType<FleetMoneyService['payFromTreasury']>> | null = null;
    if (method === 'treasury') {
      if (!input.treasuryId) throw new BusinessRuleError('Choose the treasury that paid.', { code: 'FLEET.PAYMENT_TREASURY_REQUIRED' });
      treasury = await this.money.payFromTreasury(trx, input.treasuryId, cost, currency, actor);
    } else {
      if (!input.supplierId) throw new BusinessRuleError('Choose the supplier to pay on account.', { code: 'FLEET.PAYMENT_SUPPLIER_REQUIRED' });
      await this.money.assertOnAccount(trx, input.supplierId, actor);
    }
    const branchId = doc.branch_id ?? treasury?.branch_id ?? null;
    await trx
      .updateTable('vehicle_documents')
      .set({
        cost_minor: cost.toString(),
        currency,
        payment_method: method,
        treasury_id: treasury?.id ?? null,
        supplier_id: method === 'supplier' ? input.supplierId! : null,
        category_id: category.id,
        branch_id: branchId,
        paid_date: paidDate,
      })
      .where('id', '=', id)
      .execute();
    const label = documentLabel(doc.kind, doc.document_number);
    await this.money.writePosted(trx, actor, id, {
      document: 'document',
      number: label,
      date: paidDate,
      branchId,
      currency,
      description: [label, doc.plate_number ?? doc.holder_name].filter(Boolean).join(' — '),
      credit: treasury ? { kind: 'treasury', treasuryId: treasury.id } : { kind: 'supplier', supplierId: input.supplierId! },
      lines: [
        {
          categoryId: category.id,
          categoryName: category.name,
          categoryAccountId: category.chart_of_account_id,
          costCenterId: doc.cost_center_id ?? null,
          amountMinorUnits: cost.toString(),
          description: null,
        },
      ],
    });
  }

  /** Deleting is for a row entered by mistake: the row it renewed becomes current again. */
  async delete(db: Kysely<TenantDatabase>, id: string): Promise<void> {
    await withTransaction(db, async (trx) => {
      const row = await trx
        .selectFrom('vehicle_documents')
        .select(['id', 'renewed_by_id', 'payment_method', 'payment_voided_at'])
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (!row) throw entityNotFound('VEHICLE_DOCUMENT', id);
      if (row.renewed_by_id) throw new BusinessRuleError('A renewed document is history.', { code: 'FLEET.DOCUMENT_RENEWED' });
      // A posted payment is undone by its own void first (the mirror entry), never by deleting the row.
      if (row.payment_method !== 'none' && !row.payment_voided_at) throw new BusinessRuleError('Void the payment first.', { code: 'FLEET.DOCUMENT_PAID' });
      await trx.updateTable('vehicle_documents').set({ renewed_by_id: null, updated_at: new Date() }).where('renewed_by_id', '=', id).execute();
      await trx.deleteFrom('vehicle_documents').where('id', '=', id).execute();
    });
  }
}

const CURRENT = 'd.renewed_by_id IS NULL';

/** The renewals in SQL (gap #59); `d` = vehicle_documents, with baseQuery()'s joins and columns. */
function documentList(today: string): DocumentListSpec {
  // `today` is the server's own date (localIsoDate), checked before it is written into the SQL.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error(`Bad date: ${today}`);
  const day = `DATE '${today}'`;
  return {
    from:
      'vehicle_documents d LEFT JOIN vehicles v ON v.id = d.vehicle_id LEFT JOIN employees e ON e.id = d.employee_id ' +
      'LEFT JOIN treasuries t ON t.id = d.treasury_id LEFT JOIN suppliers s ON s.id = d.supplier_id',
    extraColumns: 'v.plate_number AS vehicle_plate, e.full_name AS employee_name, t.name AS treasury_name, s.name AS supplier_name',
    dateExpr: 'd.expiry_date',
    branchColumn: null,
    searchColumns: ['d.document_number', 'd.title', 'd.issuer', 'v.plate_number', 'v.code', 'e.full_name', 'd.holder_name'],
    // documentStatus() (fleet-due.ts): renewed, else expired before today, else due soon inside its remind days.
    statusExpr:
      `CASE WHEN d.renewed_by_id IS NOT NULL THEN 'renewed' WHEN d.expiry_date < ${day} THEN 'expired' ` +
      `WHEN d.expiry_date - ${day} <= d.remind_days THEN 'due_soon' ELSE 'valid' END`,
    orderBy: 'd.expiry_date ASC, d.created_at DESC, d.id DESC',
    extraCounts: { current: CURRENT },
  };
}

function baseQuery(db: Kysely<TenantDatabase>) {
  return db
    .selectFrom('vehicle_documents as d')
    .leftJoin('vehicles as v', 'v.id', 'd.vehicle_id')
    .leftJoin('employees as e', 'e.id', 'd.employee_id')
    .leftJoin('treasuries as t', 't.id', 'd.treasury_id')
    .leftJoin('suppliers as s', 's.id', 'd.supplier_id')
    .selectAll('d')
    .select(['v.plate_number as vehicle_plate', 'e.full_name as employee_name', 't.name as treasury_name', 's.name as supplier_name']);
}

/** How a renewal is named on its entry and in the treasury statement: «رخصة تسيير 12345». */
export function documentLabel(kind: string, documentNumber: string | null): string {
  const label = KIND_LABELS[kind as VehicleDocumentKindDto] ?? KIND_LABELS.other;
  return documentNumber ? `${label} ${documentNumber}` : label;
}

type DocumentRow = {
  id: string;
  vehicle_id: string | null;
  vehicle_plate: string | null;
  employee_id: string | null;
  employee_name: string | null;
  holder_name: string | null;
  kind: string;
  title: string | null;
  document_number: string | null;
  issuer: string | null;
  start_date: string | null;
  expiry_date: string;
  remind_days: number;
  notes: string | null;
  renewed_by_id: string | null;
  created_at: Date;
  cost_minor: string;
  currency: string | null;
  payment_method: string;
  treasury_id: string | null;
  treasury_name: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
  paid_date: string | null;
  payment_voided_at: Date | null;
  payment_void_reason: string | null;
};

function toDto(row: DocumentRow, today: string): VehicleDocumentDto {
  const { status, daysLeft } = documentStatus({ expiryDate: row.expiry_date, remindDays: row.remind_days, renewed: row.renewed_by_id !== null, today });
  return {
    id: row.id,
    vehicleId: row.vehicle_id,
    vehiclePlate: row.vehicle_plate,
    employeeId: row.employee_id,
    holderName: row.employee_name ?? row.holder_name,
    kind: row.kind as VehicleDocumentKindDto,
    title: row.title,
    documentNumber: row.document_number,
    issuer: row.issuer,
    startDate: row.start_date,
    expiryDate: row.expiry_date,
    remindDays: row.remind_days,
    notes: row.notes,
    renewedById: row.renewed_by_id,
    status,
    daysLeft,
    createdAt: row.created_at,
    cost: row.currency && BigInt(row.cost_minor) > 0n ? { amountMinorUnits: row.cost_minor, currency: row.currency } : null,
    paymentMethod: row.payment_method as FleetPaymentMethodDto,
    treasuryId: row.treasury_id,
    treasuryName: row.treasury_name,
    supplierId: row.supplier_id,
    supplierName: row.supplier_name,
    paidDate: row.paid_date ? toIsoDay(row.paid_date) : null,
    paymentVoidedAt: row.payment_voided_at,
    paymentVoidReason: row.payment_void_reason,
  };
}
