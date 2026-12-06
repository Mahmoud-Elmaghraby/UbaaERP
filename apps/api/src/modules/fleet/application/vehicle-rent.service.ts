import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import type {
  CreateRentContractDto,
  GenerateRentChargesResultDto,
  RentChargeDto,
  RentChargeQueryDto,
  RentContractChangeDto,
  RentContractDto,
  RentContractQueryDto,
  UpdateRentChargeDto,
  UpdateRentContractDto,
  VoidFleetCostDto,
} from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { withTransaction } from '../../../database/tenant/transaction.util';
import { BusinessRuleError } from '../../../shared/errors/domain-errors';
import { entityNotFound } from '../../../shared/errors/entity-errors';
import { assertDocumentDate, toIsoDay } from '../../../shared/time/document-date-guard';
import { localIsoDate } from '../../../shared/time/local-date';
import { lockRowsForUpdate } from '../../../shared/persistence/row-locks';
import { pageDocuments, type DocumentListSpec, type DocumentPage } from '../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../shared/list-scope/list-scope';
import { NumberingSequencesService } from '../../settings/application/services/numbering-sequences.service';
import { FleetMoneyService, voidDateFor, type FleetActor } from './fleet-money.service';
import { amountOn, dueRentMonths, isPausedOn, nextRentDue, type RentEventKind, type RentScheduleEvent, type RentScheduleInput } from '../domain/rent-schedule';

const CONTRACT_NUMBERING = 'fleet_rent_contract';
const CHARGE_NUMBERING = 'fleet_rent_charge';

type ContractRow = Awaited<ReturnType<ReturnType<typeof contractQuery>['executeTakeFirstOrThrow']>>;
type ChargeRow = Awaited<ReturnType<ReturnType<typeof chargeQuery>['executeTakeFirstOrThrow']>>;

/**
 * A rented vehicle's rent (migration 0162, owner's design 2026-11-30): the contract (VR-) with the lessor as a
 * supplier, and one rent month (RT-) per due date, made by the fleet's schedule (FleetSchedulerService, hourly, and
 * "generate now"). A month is a draft for review unless the contract auto-posts; posting writes 'fleet.cost.posted':
 * Dr the rent item («إيجارات») on the vehicle's cost centre and branch / Cr payables naming the lessor, so the
 * lessor is paid by the normal supplier payment. The contract can be paused and resumed (paused months are never
 * caught up), its amount changed from a date, ended when the vehicle is returned, and switched between draft and
 * auto-post. A change never rewrites a posted month: it is refused until that month is voided (mirror entry).
 */
@Injectable()
export class VehicleRentService {
  constructor(
    private readonly numbering: NumberingSequencesService,
    private readonly money: FleetMoneyService,
  ) {}

  // ── contracts ────────────────────────────────────────────────────────────

  async listContracts(db: Kysely<TenantDatabase>, query: RentContractQueryDto): Promise<RentContractDto[]> {
    let q = contractQuery(db);
    if (query.vehicleId) q = q.where('c.vehicle_id', '=', query.vehicleId);
    if (query.supplierId) q = q.where('c.supplier_id', '=', query.supplierId);
    if (query.status) q = q.where('c.status', '=', query.status);
    const rows = await q.orderBy('c.start_date', 'desc').orderBy('c.created_at', 'desc').execute();
    return this.contractDtos(db, rows);
  }

  /**
   * One page of the rent contracts (gap #59), latest start first: tab = active / paused / ended, vehicle, lessor,
   * start date, branch (the user's branches in SQL), search.
   */
  async pageContracts(
    db: Kysely<TenantDatabase>,
    query: RentContractQueryDto,
    scope: ListScope,
    paging: { limit: number; offset: number },
  ): Promise<DocumentPage<RentContractDto>> {
    const narrow: RawBuilder<boolean>[] = [];
    if (query.vehicleId) narrow.push(sql<boolean>`d.vehicle_id = ${query.vehicleId}::uuid`);
    const result = await pageDocuments<ContractRow>(
      db,
      CONTRACT_LIST,
      { status: query.status, partyId: query.supplierId, fromDate: query.fromDate, toDate: query.toDate, branchId: query.branchId, q: query.q, narrow },
      scope,
      paging,
    );
    return { ...result, rows: await this.contractDtos(db, result.rows) };
  }

  private async contractDtos(db: Kysely<TenantDatabase>, rows: ContractRow[]): Promise<RentContractDto[]> {
    if (rows.length === 0) return [];
    const events = await this.eventsOf(db, rows.map((r) => r.id));
    const today = localIsoDate();
    return rows.map((row) => toContractDto(row, events.get(row.id) ?? [], today));
  }

  async getContract(db: Kysely<TenantDatabase>, id: string): Promise<RentContractDto> {
    const row = await contractQuery(db).where('c.id', '=', id).executeTakeFirst();
    if (!row) throw entityNotFound('VEHICLE_RENT_CONTRACT', id);
    const events = (await this.eventsOf(db, [id])).get(id) ?? [];
    const charges = await chargeQuery(db).where('r.contract_id', '=', id).orderBy('r.due_date', 'desc').execute();
    return { ...toContractDto(row, events, localIsoDate()), events: events.map(toEventDto), charges: charges.map(toChargeDto) };
  }

  async createContract(db: Kysely<TenantDatabase>, input: CreateRentContractDto, actor: FleetActor): Promise<RentContractDto> {
    const id = randomUUID();
    await withTransaction(db, async (trx) => {
      await lockRowsForUpdate(trx, 'vehicles', [input.vehicleId]);
      const vehicle = await vehicleOf(trx, input.vehicleId);
      if (vehicle.ownership !== 'rented') {
        throw new BusinessRuleError('The vehicle is owned, not rented.', { code: 'FLEET.RENT_VEHICLE_NOT_RENTED', params: { plate: vehicle.plate_number } });
      }
      const open = await trx.selectFrom('vehicle_rent_contracts').select('number').where('vehicle_id', '=', vehicle.id).where('status', '<>', 'ended').executeTakeFirst();
      if (open) throw new BusinessRuleError('The vehicle has an open rent contract.', { code: 'FLEET.RENT_CONTRACT_OPEN', params: { plate: vehicle.plate_number, number: open.number } });
      await this.money.assertOnAccount(trx, input.supplierId, actor);
      if (input.categoryId) await this.money.categoryById(trx, input.categoryId, 'rent');
      else await this.money.category(trx, 'rent');
      const currency = await this.money.companyCurrency(trx);
      const number = await this.numbering.allocateNext(trx, CONTRACT_NUMBERING, null);
      await trx
        .insertInto('vehicle_rent_contracts')
        .values({
          id,
          number: number.formatted,
          vehicle_id: vehicle.id,
          supplier_id: input.supplierId,
          branch_id: vehicle.branch_id,
          currency,
          start_date: input.startDate,
          end_date: input.endDate ?? null,
          monthly_amount_minor: input.monthlyAmountMinorUnits,
          auto_post: input.autoPost ?? false,
          return_date: null,
          lessor_reference: input.lessorReference ?? null,
          category_id: input.categoryId ?? null,
          notes: input.notes ?? null,
          created_by: actor.userId,
        })
        .execute();
      await addEvent(trx, id, 'created', input.startDate, input.monthlyAmountMinorUnits, null, actor);
    });
    return this.getContract(db, id);
  }

  async updateContract(db: Kysely<TenantDatabase>, id: string, input: UpdateRentContractDto): Promise<RentContractDto> {
    await withTransaction(db, async (trx) => {
      const contract = await lockContract(trx, id);
      if (contract.status === 'ended') throw new BusinessRuleError('The contract has ended.', { code: 'FLEET.RENT_CONTRACT_ENDED', params: { number: contract.number } });
      if (input.endDate !== undefined && input.endDate !== null) {
        const start = toIsoDay(contract.start_date);
        if (input.endDate < start) throw new BusinessRuleError('Before the start.', { code: 'FLEET.RENT_BEFORE_START', params: { date: start } });
        // Months after the new end: posted ones must be voided first, drafts go.
        await assertNothingPostedAfter(trx, id, nextDay(input.endDate));
        await trx.deleteFrom('vehicle_rent_charges').where('contract_id', '=', id).where('status', '=', 'draft').where('due_date', '>', input.endDate).execute();
      }
      await trx
        .updateTable('vehicle_rent_contracts')
        .set({
          ...(input.endDate !== undefined ? { end_date: input.endDate } : {}),
          ...(input.lessorReference !== undefined ? { lessor_reference: input.lessorReference } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          updated_at: new Date(),
        })
        .where('id', '=', id)
        .execute();
    });
    return this.getContract(db, id);
  }

  /** A change from a date: amount, pause, resume, the vehicle's return, auto-post. */
  async change(db: Kysely<TenantDatabase>, id: string, input: RentContractChangeDto, actor: FleetActor): Promise<RentContractDto> {
    await withTransaction(db, async (trx) => {
      const contract = await lockContract(trx, id);
      if (contract.status === 'ended') throw new BusinessRuleError('The contract has ended.', { code: 'FLEET.RENT_CONTRACT_ENDED', params: { number: contract.number } });
      const start = toIsoDay(contract.start_date);
      if (input.kind === 'auto_post') {
        await trx.updateTable('vehicle_rent_contracts').set({ auto_post: input.autoPost, updated_at: new Date() }).where('id', '=', id).execute();
        await addEvent(trx, id, input.autoPost ? 'auto_post_on' : 'auto_post_off', localIsoDate(), null, input.notes ?? null, actor);
        return;
      }
      const date = input.effectiveDate;
      if (date < start) throw new BusinessRuleError('Before the start.', { code: 'FLEET.RENT_BEFORE_START', params: { date: start } });
      if (input.kind !== 'amount_changed') {
        // Pauses, resumes and the return move forward in time only.
        const last = await trx
          .selectFrom('vehicle_rent_contract_events')
          .select('effective_date')
          .where('contract_id', '=', id)
          .where('kind', 'in', ['paused', 'resumed'])
          .orderBy('effective_date', 'desc')
          .executeTakeFirst();
        const lastDate = last ? toIsoDay(last.effective_date) : null;
        if (lastDate && date < lastDate) throw new BusinessRuleError('Before the last pause / resume.', { code: 'FLEET.RENT_CHANGE_BEFORE_LAST', params: { date: lastDate } });
      }
      switch (input.kind) {
        case 'amount_changed': {
          await assertNothingPostedAfter(trx, id, date);
          await trx
            .updateTable('vehicle_rent_charges')
            .set({ amount_minor: input.amountMinorUnits, updated_at: new Date() })
            .where('contract_id', '=', id)
            .where('status', '=', 'draft')
            .where('due_date', '>=', date)
            .execute();
          await trx.updateTable('vehicle_rent_contracts').set({ monthly_amount_minor: input.amountMinorUnits, updated_at: new Date() }).where('id', '=', id).execute();
          await addEvent(trx, id, 'amount_changed', date, input.amountMinorUnits, input.notes ?? null, actor);
          return;
        }
        case 'paused': {
          if (contract.status !== 'active') throw new BusinessRuleError('Not running.', { code: 'FLEET.RENT_NOT_ACTIVE', params: { number: contract.number } });
          await assertNothingPostedAfter(trx, id, date);
          await trx.deleteFrom('vehicle_rent_charges').where('contract_id', '=', id).where('status', '=', 'draft').where('due_date', '>=', date).execute();
          await trx.updateTable('vehicle_rent_contracts').set({ status: 'paused', updated_at: new Date() }).where('id', '=', id).execute();
          await addEvent(trx, id, 'paused', date, null, input.notes ?? null, actor);
          return;
        }
        case 'resumed': {
          if (contract.status !== 'paused') throw new BusinessRuleError('Not paused.', { code: 'FLEET.RENT_NOT_PAUSED', params: { number: contract.number } });
          await trx.updateTable('vehicle_rent_contracts').set({ status: 'active', updated_at: new Date() }).where('id', '=', id).execute();
          await addEvent(trx, id, 'resumed', date, null, input.notes ?? null, actor);
          return;
        }
        case 'ended': {
          await assertNothingPostedAfter(trx, id, date);
          await trx.deleteFrom('vehicle_rent_charges').where('contract_id', '=', id).where('status', '=', 'draft').where('due_date', '>=', date).execute();
          await trx.updateTable('vehicle_rent_contracts').set({ status: 'ended', return_date: date, updated_at: new Date() }).where('id', '=', id).execute();
          await addEvent(trx, id, 'ended', date, null, input.notes ?? null, actor);
          return;
        }
      }
    });
    return this.getContract(db, id);
  }

  // ── months (charges) ─────────────────────────────────────────────────────

  async listCharges(db: Kysely<TenantDatabase>, query: RentChargeQueryDto): Promise<RentChargeDto[]> {
    let q = chargeQuery(db);
    if (query.vehicleId) q = q.where('r.vehicle_id', '=', query.vehicleId);
    if (query.contractId) q = q.where('r.contract_id', '=', query.contractId);
    if (query.status) q = q.where('r.status', '=', query.status);
    if (query.from) q = q.where('r.due_date', '>=', query.from);
    if (query.to) q = q.where('r.due_date', '<=', query.to);
    const rows = await q.orderBy('r.due_date', 'desc').orderBy('r.number', 'desc').execute();
    return rows.map(toChargeDto);
  }

  /**
   * One page of the rent months (gap #59), latest due first: tab = draft / posted / voided / skipped, vehicle,
   * contract, lessor, due date, branch (the user's branches in SQL), search; totals of the rent (voided and skipped
   * months count 0).
   */
  async pageCharges(
    db: Kysely<TenantDatabase>,
    query: RentChargeQueryDto,
    scope: ListScope,
    paging: { limit: number; offset: number },
  ): Promise<DocumentPage<RentChargeDto>> {
    const narrow: RawBuilder<boolean>[] = [];
    if (query.vehicleId) narrow.push(sql<boolean>`d.vehicle_id = ${query.vehicleId}::uuid`);
    if (query.contractId) narrow.push(sql<boolean>`d.contract_id = ${query.contractId}::uuid`);
    const result = await pageDocuments<ChargeRow>(
      db,
      CHARGE_LIST,
      {
        status: query.status,
        partyId: query.supplierId,
        fromDate: query.fromDate ?? query.from,
        toDate: query.toDate ?? query.to,
        branchId: query.branchId,
        q: query.q,
        narrow,
      },
      scope,
      paging,
    );
    return { ...result, rows: result.rows.map(toChargeDto) };
  }

  async getCharge(db: Kysely<TenantDatabase>, id: string): Promise<RentChargeDto> {
    const row = await chargeQuery(db).where('r.id', '=', id).executeTakeFirst();
    if (!row) throw entityNotFound('VEHICLE_RENT_CHARGE', id);
    return toChargeDto(row);
  }

  async updateCharge(db: Kysely<TenantDatabase>, id: string, input: UpdateRentChargeDto): Promise<RentChargeDto> {
    await withTransaction(db, async (trx) => {
      const charge = await lockCharge(trx, id);
      if (charge.status !== 'draft') throw new BusinessRuleError('Not a draft.', { code: 'FLEET.RENT_CHARGE_NOT_DRAFT', params: { number: charge.number } });
      await trx
        .updateTable('vehicle_rent_charges')
        .set({
          ...(input.amountMinorUnits !== undefined ? { amount_minor: input.amountMinorUnits } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          updated_at: new Date(),
        })
        .where('id', '=', id)
        .execute();
    });
    return this.getCharge(db, id);
  }

  async postCharges(db: Kysely<TenantDatabase>, ids: string[], actor: FleetActor): Promise<RentChargeDto[]> {
    const unique = [...new Set(ids)];
    await withTransaction(db, async (trx) => {
      await lockRowsForUpdate(trx, 'vehicle_rent_charges', unique);
      for (const id of unique) {
        const charge = await trx.selectFrom('vehicle_rent_charges').selectAll().where('id', '=', id).executeTakeFirst();
        if (!charge) throw entityNotFound('VEHICLE_RENT_CHARGE', id);
        if (charge.status !== 'draft') throw new BusinessRuleError('Not a draft.', { code: 'FLEET.RENT_CHARGE_NOT_DRAFT', params: { number: charge.number } });
        await assertDocumentDate(trx, toIsoDay(charge.due_date));
        await this.post(trx, charge, actor);
      }
    });
    const rows = await chargeQuery(db).where('r.id', 'in', unique).orderBy('r.due_date').execute();
    return rows.map(toChargeDto);
  }

  async skipCharge(db: Kysely<TenantDatabase>, id: string, notes: string | null): Promise<RentChargeDto> {
    await withTransaction(db, async (trx) => {
      const charge = await lockCharge(trx, id);
      if (charge.status !== 'draft') throw new BusinessRuleError('Not a draft.', { code: 'FLEET.RENT_CHARGE_NOT_DRAFT', params: { number: charge.number } });
      await trx
        .updateTable('vehicle_rent_charges')
        .set({ status: 'skipped', ...(notes ? { notes } : {}), updated_at: new Date() })
        .where('id', '=', id)
        .execute();
    });
    return this.getCharge(db, id);
  }

  async voidCharge(db: Kysely<TenantDatabase>, id: string, input: VoidFleetCostDto, actor: FleetActor): Promise<RentChargeDto> {
    await withTransaction(db, async (trx) => {
      const charge = await lockCharge(trx, id);
      if (charge.status !== 'posted') throw new BusinessRuleError('Not posted.', { code: 'FLEET.RENT_CHARGE_NOT_POSTED', params: { number: charge.number } });
      const voidDate = voidDateFor(toIsoDay(charge.due_date), input.date, localIsoDate());
      await assertDocumentDate(trx, voidDate, { future: true });
      await trx
        .updateTable('vehicle_rent_charges')
        .set({ status: 'voided', void_date: voidDate, void_reason: input.reason, voided_by: actor.userId, voided_at: new Date(), updated_at: new Date() })
        .where('id', '=', id)
        .execute();
      await this.money.writeVoided(trx, actor, id, { document: 'rent_charge', number: charge.number, voidDate, reason: input.reason });
    });
    return this.getCharge(db, id);
  }

  /**
   * W8: makes a voided or skipped month again by hand — a new draft (new RT- number) naming the month it replaces, at
   * the contract's amount for that month (the reviewer can still edit it before posting), on the old month's branch and
   * lessor. Never automatic, and never while the month already has a live (draft / posted) rent or was already redone.
   */
  async redoCharge(db: Kysely<TenantDatabase>, id: string): Promise<RentChargeDto> {
    const newId = await withTransaction(db, async (trx) => {
      const head = await trx.selectFrom('vehicle_rent_charges').select('contract_id').where('id', '=', id).executeTakeFirst();
      if (!head) throw entityNotFound('VEHICLE_RENT_CHARGE', id);
      // The contract lock first, like the schedule, so the two never race on the same month.
      const contract = await lockContract(trx, head.contract_id);
      const charge = await lockCharge(trx, id);
      if (charge.status !== 'voided' && charge.status !== 'skipped') {
        throw new BusinessRuleError('Only a voided or skipped month can be made again.', {
          code: 'FLEET.RENT_CHARGE_NOT_REDOABLE',
          params: { number: charge.number },
        });
      }
      const dueDate = toIsoDay(charge.due_date);
      const taken = await trx
        .selectFrom('vehicle_rent_charges')
        .select('number')
        .where((eb) =>
          eb.or([
            eb('replaces_charge_id', '=', id),
            eb.and([eb('contract_id', '=', charge.contract_id), eb('due_date', '=', dueDate), eb('status', 'in', ['draft', 'posted'])]),
          ]),
        )
        .executeTakeFirst();
      if (taken) {
        throw new BusinessRuleError('This month was already made again.', {
          code: 'FLEET.RENT_MONTH_ALREADY_REDONE',
          params: { number: taken.number },
        });
      }
      const events = (await this.eventsOf(trx, [contract.id])).get(contract.id) ?? [];
      const amount = amountOn(scheduleInput(contract, events).events, dueDate) ?? BigInt(charge.amount_minor);
      const number = await this.numbering.allocateNext(trx, CHARGE_NUMBERING, null);
      const chargeId = randomUUID();
      await trx
        .insertInto('vehicle_rent_charges')
        .values({
          id: chargeId,
          number: number.formatted,
          contract_id: charge.contract_id,
          vehicle_id: charge.vehicle_id,
          branch_id: charge.branch_id,
          supplier_id: charge.supplier_id,
          due_date: dueDate,
          amount_minor: amount.toString(),
          currency: charge.currency,
          category_id: contract.category_id ?? charge.category_id,
          notes: null,
          posted_by: null,
          posted_at: null,
          void_date: null,
          void_reason: null,
          voided_by: null,
          voided_at: null,
          replaces_charge_id: id,
        })
        .execute();
      return chargeId;
    });
    return this.getCharge(db, newId);
  }

  /**
   * Makes every month due up to `today` for every contract (the schedule and "generate now"). Idempotent: one month per
   * contract and due date, ever. An auto-posting contract posts its month at once, unless the date is in a closed
   * period — then it waits as a draft (posting it needs the period reopened, or a later date by hand).
   */
  async generateDue(db: Kysely<TenantDatabase>, actor: FleetActor, today = localIsoDate()): Promise<GenerateRentChargesResultDto> {
    const contracts = await db.selectFrom('vehicle_rent_contracts').select('id').where('start_date', '<=', today).execute();
    let made = 0;
    let posted = 0;
    for (const { id } of contracts) {
      await withTransaction(db, async (trx) => {
        const contract = await lockContract(trx, id);
        const events = (await this.eventsOf(trx, [id])).get(id) ?? [];
        const due = dueRentMonths(scheduleInput(contract, events), today);
        if (due.length === 0) return;
        const existing = await trx.selectFrom('vehicle_rent_charges').select('due_date').where('contract_id', '=', id).execute();
        const have = new Set(existing.map((e) => toIsoDay(e.due_date)));
        const vehicle = await vehicleOf(trx, contract.vehicle_id);
        for (const month of due) {
          if (have.has(month.dueDate)) continue;
          const number = await this.numbering.allocateNext(trx, CHARGE_NUMBERING, null);
          const chargeId = randomUUID();
          await trx
            .insertInto('vehicle_rent_charges')
            .values({
              id: chargeId,
              number: number.formatted,
              contract_id: id,
              vehicle_id: contract.vehicle_id,
              branch_id: vehicle.branch_id,
              supplier_id: contract.supplier_id,
              due_date: month.dueDate,
              amount_minor: month.amountMinor.toString(),
              currency: contract.currency,
              category_id: contract.category_id,
              notes: null,
              posted_by: null,
              posted_at: null,
              void_date: null,
              void_reason: null,
              voided_by: null,
              voided_at: null,
              replaces_charge_id: null,
            })
            .execute();
          made += 1;
          if (contract.auto_post && (await dateOpen(trx, month.dueDate))) {
            const charge = await trx.selectFrom('vehicle_rent_charges').selectAll().where('id', '=', chargeId).executeTakeFirstOrThrow();
            await this.post(trx, charge, actor);
            posted += 1;
          }
        }
      });
    }
    return { made, posted };
  }

  private async post(trx: Kysely<TenantDatabase>, charge: { id: string; number: string; contract_id: string; vehicle_id: string; branch_id: string; supplier_id: string; due_date: string; amount_minor: string; currency: string; category_id: string | null }, actor: FleetActor): Promise<void> {
    const vehicle = await vehicleOf(trx, charge.vehicle_id);
    const category = await this.money.categoryById(trx, charge.category_id, 'rent');
    const contract = await trx.selectFrom('vehicle_rent_contracts').select('number').where('id', '=', charge.contract_id).executeTakeFirstOrThrow();
    const supplier = await trx.selectFrom('suppliers').select('name').where('id', '=', charge.supplier_id).executeTakeFirstOrThrow();
    const dueDate = toIsoDay(charge.due_date);
    await trx
      .updateTable('vehicle_rent_charges')
      .set({ status: 'posted', category_id: category.id, posted_by: actor.userId, posted_at: new Date(), updated_at: new Date() })
      .where('id', '=', charge.id)
      .execute();
    await this.money.writePosted(trx, actor, charge.id, {
      document: 'rent_charge',
      number: charge.number,
      date: dueDate,
      branchId: charge.branch_id,
      currency: charge.currency,
      description: `إيجار العربية ${vehicle.plate_number} — شهر ${dueDate.slice(0, 7)} — ${supplier.name} (${contract.number} / ${charge.number})`,
      credit: { kind: 'supplier', supplierId: charge.supplier_id },
      lines: [
        {
          categoryId: category.id,
          categoryName: category.name,
          categoryAccountId: category.chart_of_account_id,
          costCenterId: vehicle.cost_center_id,
          amountMinorUnits: charge.amount_minor,
          description: null,
        },
      ],
    });
  }

  private async eventsOf(db: Kysely<TenantDatabase>, ids: string[]): Promise<Map<string, EventRow[]>> {
    const map = new Map<string, EventRow[]>();
    if (ids.length === 0) return map;
    const rows = await db
      .selectFrom('vehicle_rent_contract_events')
      .selectAll()
      .where('contract_id', 'in', ids)
      .orderBy('effective_date')
      .orderBy('created_at')
      .execute();
    for (const row of rows) {
      const list = map.get(row.contract_id) ?? [];
      list.push(row);
      map.set(row.contract_id, list);
    }
    return map;
  }
}

type EventRow = {
  id: string;
  contract_id: string;
  kind: string;
  effective_date: string;
  amount_minor: string | null;
  notes: string | null;
  created_at: Date;
};

function scheduleEvents(events: EventRow[]): RentScheduleEvent[] {
  return events.map((e, order) => ({
    kind: e.kind as RentEventKind,
    effectiveDate: toIsoDay(e.effective_date),
    amountMinor: e.amount_minor !== null ? BigInt(e.amount_minor) : null,
    order,
  }));
}

function scheduleInput(contract: { start_date: string; end_date: string | null; return_date: string | null }, events: EventRow[]): RentScheduleInput {
  return {
    startDate: toIsoDay(contract.start_date),
    endDate: contract.end_date ? toIsoDay(contract.end_date) : null,
    returnDate: contract.return_date ? toIsoDay(contract.return_date) : null,
    events: scheduleEvents(events),
  };
}

async function addEvent(
  trx: Kysely<TenantDatabase>,
  contractId: string,
  kind: RentEventKind,
  date: string,
  amount: string | null,
  notes: string | null,
  actor: FleetActor,
): Promise<void> {
  await trx
    .insertInto('vehicle_rent_contract_events')
    .values({ id: randomUUID(), contract_id: contractId, kind, effective_date: date, amount_minor: amount, notes, created_by: actor.userId })
    .execute();
}

/** A change from `date` may not rewrite a posted month on / after it. */
async function assertNothingPostedAfter(trx: Kysely<TenantDatabase>, contractId: string, date: string): Promise<void> {
  const posted = await trx
    .selectFrom('vehicle_rent_charges')
    .select(['number', 'due_date'])
    .where('contract_id', '=', contractId)
    .where('status', '=', 'posted')
    .where('due_date', '>=', date)
    .orderBy('due_date')
    .executeTakeFirst();
  if (posted) {
    throw new BusinessRuleError('A month on / after the date is posted.', {
      code: 'FLEET.RENT_ALREADY_CHARGED',
      params: { number: posted.number, date: toIsoDay(posted.due_date) },
    });
  }
}

async function dateOpen(trx: Kysely<TenantDatabase>, date: string): Promise<boolean> {
  try {
    await assertDocumentDate(trx, date);
    return true;
  } catch (err) {
    if (err instanceof BusinessRuleError) return false;
    throw err;
  }
}

async function lockContract(trx: Kysely<TenantDatabase>, id: string) {
  await lockRowsForUpdate(trx, 'vehicle_rent_contracts', [id]);
  const row = await trx.selectFrom('vehicle_rent_contracts').selectAll().where('id', '=', id).executeTakeFirst();
  if (!row) throw entityNotFound('VEHICLE_RENT_CONTRACT', id);
  return row;
}

async function lockCharge(trx: Kysely<TenantDatabase>, id: string) {
  await lockRowsForUpdate(trx, 'vehicle_rent_charges', [id]);
  const row = await trx.selectFrom('vehicle_rent_charges').selectAll().where('id', '=', id).executeTakeFirst();
  if (!row) throw entityNotFound('VEHICLE_RENT_CHARGE', id);
  return row;
}

async function vehicleOf(db: Kysely<TenantDatabase>, id: string) {
  const row = await db.selectFrom('vehicles').select(['id', 'plate_number', 'ownership', 'branch_id', 'cost_center_id']).where('id', '=', id).executeTakeFirst();
  if (!row) throw entityNotFound('VEHICLE', id);
  return row;
}

function nextDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** The rent contracts in SQL (gap #59); `d` = vehicle_rent_contracts, with contractQuery()'s joins and columns. */
const CONTRACT_LIST: DocumentListSpec = {
  from:
    'vehicle_rent_contracts d JOIN vehicles v ON v.id = d.vehicle_id JOIN suppliers s ON s.id = d.supplier_id ' +
    'LEFT JOIN treasury_categories tc ON tc.id = d.category_id',
  extraColumns: 'v.plate_number, s.name AS supplier_name, tc.name AS category_name',
  dateExpr: 'd.start_date',
  branchColumn: 'd.branch_id',
  partyColumn: 'd.supplier_id',
  searchColumns: ['d.number', 'v.plate_number', 'v.code', 's.name', 'd.lessor_reference'],
  orderBy: 'd.start_date DESC, d.created_at DESC, d.id DESC',
};

/** The rent months in SQL (gap #59); `d` = vehicle_rent_charges, with chargeQuery()'s joins and columns. */
const CHARGE_LIST: DocumentListSpec = {
  from:
    'vehicle_rent_charges d JOIN vehicle_rent_contracts c ON c.id = d.contract_id JOIN vehicles v ON v.id = d.vehicle_id ' +
    'JOIN suppliers s ON s.id = d.supplier_id LEFT JOIN vehicle_rent_charges rp ON rp.id = d.replaces_charge_id',
  extraColumns:
    'c.number AS contract_number, v.plate_number, s.name AS supplier_name, rp.number AS replaces_number, ' +
    '(SELECT x.number FROM vehicle_rent_charges x WHERE x.replaces_charge_id = d.id) AS replaced_by_number',
  dateExpr: 'd.due_date',
  branchColumn: 'd.branch_id',
  partyColumn: 'd.supplier_id',
  searchColumns: ['d.number', 'c.number', 'v.plate_number', 'v.code', 's.name', 'd.notes'],
  orderBy: 'd.due_date DESC, d.number DESC, d.id DESC',
  money: { amount: "CASE WHEN d.status IN ('draft', 'posted') THEN d.amount_minor ELSE 0 END", currency: 'd.currency' },
};

function contractQuery(db: Kysely<TenantDatabase>) {
  return db
    .selectFrom('vehicle_rent_contracts as c')
    .innerJoin('vehicles as v', 'v.id', 'c.vehicle_id')
    .innerJoin('suppliers as s', 's.id', 'c.supplier_id')
    .leftJoin('treasury_categories as tc', 'tc.id', 'c.category_id')
    .selectAll('c')
    .select(['v.plate_number', 's.name as supplier_name', 'tc.name as category_name']);
}

function chargeQuery(db: Kysely<TenantDatabase>) {
  return db
    .selectFrom('vehicle_rent_charges as r')
    .innerJoin('vehicle_rent_contracts as c', 'c.id', 'r.contract_id')
    .innerJoin('vehicles as v', 'v.id', 'r.vehicle_id')
    .innerJoin('suppliers as s', 's.id', 'r.supplier_id')
    .leftJoin('vehicle_rent_charges as rp', 'rp.id', 'r.replaces_charge_id')
    .selectAll('r')
    .select((eb) => [
      'c.number as contract_number',
      'v.plate_number',
      's.name as supplier_name',
      'rp.number as replaces_number',
      eb
        .selectFrom('vehicle_rent_charges as x')
        .select('x.number')
        .whereRef('x.replaces_charge_id', '=', 'r.id')
        .as('replaced_by_number'),
    ]);
}

function toEventDto(row: EventRow): NonNullable<RentContractDto['events']>[number] {
  return {
    id: row.id,
    kind: row.kind as NonNullable<RentContractDto['events']>[number]['kind'],
    effectiveDate: toIsoDay(row.effective_date),
    amountMinorUnits: row.amount_minor,
    notes: row.notes,
    createdAt: row.created_at,
  };
}

function toContractDto(row: ContractRow, events: EventRow[], today: string): RentContractDto {
  const input = scheduleInput(row, events);
  const current = amountOn(input.events, today < input.startDate ? input.startDate : today);
  return {
    id: row.id,
    number: row.number,
    vehicleId: row.vehicle_id,
    vehiclePlate: row.plate_number,
    supplierId: row.supplier_id,
    supplierName: row.supplier_name,
    branchId: row.branch_id,
    startDate: input.startDate,
    endDate: input.endDate,
    monthlyAmount: { amountMinorUnits: (current ?? BigInt(row.monthly_amount_minor)).toString(), currency: row.currency },
    autoPost: row.auto_post,
    status: row.status as RentContractDto['status'],
    returnDate: input.returnDate,
    lessorReference: row.lessor_reference,
    categoryId: row.category_id,
    categoryName: row.category_name,
    notes: row.notes,
    nextDueDate: row.status === 'ended' ? null : nextRentDue(input, today, isPausedOn(input.events, today) || row.status === 'paused'),
    createdAt: row.created_at,
  };
}

function toChargeDto(row: ChargeRow): RentChargeDto {
  return {
    id: row.id,
    number: row.number,
    contractId: row.contract_id,
    contractNumber: row.contract_number,
    vehicleId: row.vehicle_id,
    vehiclePlate: row.plate_number,
    branchId: row.branch_id,
    supplierId: row.supplier_id,
    supplierName: row.supplier_name,
    dueDate: toIsoDay(row.due_date),
    amount: { amountMinorUnits: row.amount_minor, currency: row.currency },
    status: row.status as RentChargeDto['status'],
    notes: row.notes,
    postedAt: row.posted_at,
    voidDate: row.void_date ? toIsoDay(row.void_date) : null,
    voidReason: row.void_reason,
    replacesNumber: row.replaces_number ?? null,
    replacedByNumber: row.replaced_by_number ?? null,
  };
}
