import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { TreasuryMovementRegistry, type TreasuryMovement, type TreasuryMovementSource } from '../../../shared/treasury/treasury-movements';
import { toIsoDay } from '../../../shared/time/document-date-guard';
import { documentLabel } from '../application/vehicle-documents.service';

/**
 * The cash fleet costs move (migration 0161), for treasury balances, statements and the cash a box may still pay
 * out: fuel, maintenance and renewals paid from a treasury leave it on their date; a voided one comes back on its
 * void date (the row stays). Fill-ups on a station's account and supplier-paid records move no treasury.
 */
@Injectable()
export class FleetTreasuryMovements implements TreasuryMovementSource, OnModuleInit {
  constructor(private readonly registry: TreasuryMovementRegistry) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async listMovements(db: Kysely<TenantDatabase>, treasuryId: string | null): Promise<TreasuryMovement[]> {
    let fuel = db
      .selectFrom('vehicle_fuel_logs as f')
      .innerJoin('vehicles as v', 'v.id', 'f.vehicle_id')
      .select(['f.id', 'f.number', 'f.treasury_id', 'f.fuel_date as date', 'f.amount_minor as amount', 'f.currency', 'f.status', 'f.void_date', 'f.created_at', 'f.voided_at', 'f.station_name', 'f.liters', 'v.plate_number'])
      .where('f.payment_method', '=', 'treasury');
    let services = db
      .selectFrom('vehicle_services as s')
      .innerJoin('vehicles as v', 'v.id', 's.vehicle_id')
      .select(['s.id', 's.number', 's.treasury_id', 's.service_date as date', 's.total_minor as amount', 's.currency', 's.status', 's.void_date', 's.created_at', 's.voided_at', 's.vendor_name', 'v.plate_number'])
      .where('s.payment_method', '=', 'treasury');
    let documents = db
      .selectFrom('vehicle_documents as d')
      .leftJoin('vehicles as v', 'v.id', 'd.vehicle_id')
      .select(['d.id', 'd.kind', 'd.document_number', 'd.treasury_id', 'd.paid_date as date', 'd.cost_minor as amount', 'd.currency', 'd.payment_void_date', 'd.created_at', 'd.payment_voided_at', 'd.holder_name', 'v.plate_number'])
      .where('d.payment_method', '=', 'treasury');
    if (treasuryId) {
      fuel = fuel.where('f.treasury_id', '=', treasuryId);
      services = services.where('s.treasury_id', '=', treasuryId);
      documents = documents.where('d.treasury_id', '=', treasuryId);
    }
    const [fuelRows, serviceRows, documentRows] = await Promise.all([fuel.execute(), services.execute(), documents.execute()]);

    const out: TreasuryMovement[] = [];
    const push = (m: {
      id: string;
      number: string;
      treasuryId: string | null;
      date: string | null;
      amount: string;
      currency: string | null;
      voidDate: string | null;
      createdAt: Date;
      voidedAt: Date | null;
      counterparty: string | null;
      description: string;
    }) => {
      if (!m.treasuryId || !m.date || !m.currency) return;
      const base = { treasuryId: m.treasuryId, currency: m.currency, documentId: m.id, number: m.number, counterparty: m.counterparty, description: m.description };
      out.push({ ...base, date: toIsoDay(m.date), amountMinor: -BigInt(m.amount), kind: 'fleet_cost', sequence: new Date(m.createdAt).toISOString() });
      if (m.voidDate) {
        out.push({
          ...base,
          date: toIsoDay(m.voidDate),
          amountMinor: BigInt(m.amount),
          kind: 'fleet_cost_void',
          sequence: new Date(m.voidedAt ?? m.createdAt).toISOString(),
        });
      }
    };
    for (const f of fuelRows) {
      push({
        id: f.id,
        number: f.number,
        treasuryId: f.treasury_id,
        date: f.date,
        amount: f.amount,
        currency: f.currency,
        voidDate: f.status === 'voided' ? f.void_date : null,
        createdAt: f.created_at,
        voidedAt: f.voided_at,
        counterparty: f.station_name,
        description: `تفويل ${f.plate_number} — ${Number(f.liters)} لتر`,
      });
    }
    for (const s of serviceRows) {
      push({
        id: s.id,
        number: s.number,
        treasuryId: s.treasury_id,
        date: s.date,
        amount: s.amount,
        currency: s.currency,
        voidDate: s.status === 'voided' ? s.void_date : null,
        createdAt: s.created_at,
        voidedAt: s.voided_at,
        counterparty: s.vendor_name,
        description: `صيانة ${s.plate_number}`,
      });
    }
    for (const d of documentRows) {
      push({
        id: d.id,
        number: documentLabel(d.kind, d.document_number),
        treasuryId: d.treasury_id,
        date: d.date,
        amount: d.amount,
        currency: d.currency,
        voidDate: d.payment_void_date,
        createdAt: d.created_at,
        voidedAt: d.payment_voided_at,
        counterparty: null,
        description: `${documentLabel(d.kind, null)} ${d.plate_number ?? d.holder_name ?? ''}`.trim(),
      });
    }
    return out;
  }
}
