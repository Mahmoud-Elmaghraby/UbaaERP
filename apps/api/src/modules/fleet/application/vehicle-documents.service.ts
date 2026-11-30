import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type {
  CreateVehicleDocumentDto,
  RenewVehicleDocumentDto,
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
import { documentStatus } from '../domain/fleet-due';

/**
 * Renewals of the fleet (migration 0160): a vehicle's traffic licence, insurance, inspection and other papers,
 * and a driver's licence (held by an employee or a named person). Renewing adds a new row and marks the old one
 * renewed, so the history of every licence stays; only the current row raises alerts.
 */
@Injectable()
export class VehicleDocumentsService {
  async list(db: Kysely<TenantDatabase>, query: VehicleDocumentQueryDto): Promise<VehicleDocumentDto[]> {
    let q = baseQuery(db);
    if (query.vehicleId) q = q.where('d.vehicle_id', '=', query.vehicleId);
    if (query.kind) q = q.where('d.kind', '=', query.kind);
    if (!query.includeRenewed) q = q.where('d.renewed_by_id', 'is', null);
    const rows = await q.orderBy('d.expiry_date').orderBy('d.created_at', 'desc').limit(2000).execute();
    const today = localIsoDate();
    return rows.map((row) => toDto(row, today));
  }

  async getById(db: Kysely<TenantDatabase>, id: string): Promise<VehicleDocumentDto> {
    const row = await baseQuery(db).where('d.id', '=', id).executeTakeFirst();
    if (!row) throw entityNotFound('VEHICLE_DOCUMENT', id);
    return toDto(row, localIsoDate());
  }

  async create(db: Kysely<TenantDatabase>, input: CreateVehicleDocumentDto, actorUserId: string | null): Promise<VehicleDocumentDto> {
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
    await db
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
  async renew(db: Kysely<TenantDatabase>, id: string, input: RenewVehicleDocumentDto, actorUserId: string | null): Promise<VehicleDocumentDto> {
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
    });
    return this.getById(db, newId);
  }

  /** Deleting is for a row entered by mistake: the row it renewed becomes current again. */
  async delete(db: Kysely<TenantDatabase>, id: string): Promise<void> {
    await withTransaction(db, async (trx) => {
      const row = await trx.selectFrom('vehicle_documents').select(['id', 'renewed_by_id']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!row) throw entityNotFound('VEHICLE_DOCUMENT', id);
      if (row.renewed_by_id) throw new BusinessRuleError('A renewed document is history.', { code: 'FLEET.DOCUMENT_RENEWED' });
      await trx.updateTable('vehicle_documents').set({ renewed_by_id: null, updated_at: new Date() }).where('renewed_by_id', '=', id).execute();
      await trx.deleteFrom('vehicle_documents').where('id', '=', id).execute();
    });
  }
}

function baseQuery(db: Kysely<TenantDatabase>) {
  return db
    .selectFrom('vehicle_documents as d')
    .leftJoin('vehicles as v', 'v.id', 'd.vehicle_id')
    .leftJoin('employees as e', 'e.id', 'd.employee_id')
    .selectAll('d')
    .select(['v.plate_number as vehicle_plate', 'e.full_name as employee_name']);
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
  };
}
