import { Inject, Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { WAREHOUSE_REPOSITORY, type WarehouseRepository } from '../ports/warehouse.repository';
import {
  WAREHOUSE_LOCATION_REPOSITORY,
  type WarehouseLocationRepository,
} from '../ports/warehouse-location.repository';
import type { Warehouse, CreateWarehouseInput, UpdateWarehouseInput } from '../../domain/warehouse.entity';
import {
  DEFAULT_LOCATION_CODE,
  DEFAULT_LOCATION_NAME,
  type WarehouseLocation,
} from '../../domain/warehouse-location.entity';
import { BusinessRuleError, ConflictError, isPostgresForeignKeyViolation, isPostgresUniqueViolation } from '../errors';
import { duplicateEntity, entityNotFound } from '../../../../shared/errors/entity-errors';
import { vanByWarehouse } from '../../../../shared/vans/rep-vans';

export interface WarehouseWithDefaultLocation extends Warehouse {
  defaultLocation: WarehouseLocation;
}

@Injectable()
export class WarehousesService {
  constructor(
    @Inject(WAREHOUSE_REPOSITORY) private readonly repository: WarehouseRepository,
    @Inject(WAREHOUSE_LOCATION_REPOSITORY) private readonly locations: WarehouseLocationRepository,
  ) {}

  list(db: Kysely<TenantDatabase>): Promise<Warehouse[]> {
    return this.repository.list(db);
  }

  async getById(db: Kysely<TenantDatabase>, id: string): Promise<Warehouse> {
    const warehouse = await this.repository.findById(db, id);
    if (!warehouse) throw entityNotFound('WAREHOUSE', id);
    return warehouse;
  }

  /**
   * Creates the warehouse and its one auto-provisioned "default" location
   * in the same transaction — every stock_levels/stock_movements row keys
   * off location_id, so a warehouse must never exist with zero locations
   * (same "always at least one" pattern as ProductsService's default
   * variant). Tenants that never bother naming sub-locations still work
   * end-to-end; tenants that do can add more via WarehouseLocationsService.
   */
  async create(db: Kysely<TenantDatabase>, input: CreateWarehouseInput): Promise<WarehouseWithDefaultLocation> {
    await this.assertLoadFrom(db, null, input.kind ?? 'standard', input.loadFromWarehouseId ?? null);
    try {
      return await db.transaction().execute(async (trx) => {
        const warehouse = await this.repository.create(trx, input);
        const defaultLocation = await this.locations.create(trx, {
          warehouseId: warehouse.id,
          code: DEFAULT_LOCATION_CODE,
          name: DEFAULT_LOCATION_NAME,
        });
        return { ...warehouse, defaultLocation };
      });
    } catch (err) {
      if (isPostgresUniqueViolation(err)) {
        throw duplicateEntity('WAREHOUSE', 'code', input.code);
      }
      if (isPostgresForeignKeyViolation(err)) {
        throw entityNotFound('BRANCH', input.branchId);
      }
      throw err;
    }
  }

  async update(db: Kysely<TenantDatabase>, id: string, input: UpdateWarehouseInput): Promise<Warehouse> {
    const current = await this.getById(db, id);
    const kind = input.kind ?? current.kind;
    if (kind !== current.kind) await this.assertKindChangeable(db, current);
    // A plain warehouse has no load source; a van keeps its own unless one is given.
    const loadFromWarehouseId = kind === 'van' ? (input.loadFromWarehouseId !== undefined ? input.loadFromWarehouseId : current.loadFromWarehouseId) : null;
    await this.assertLoadFrom(db, id, kind, loadFromWarehouseId);
    try {
      const updated = await this.repository.update(db, id, { ...input, kind, loadFromWarehouseId });
      if (!updated) throw entityNotFound('WAREHOUSE', id);
      return updated;
    } catch (err) {
      if (isPostgresUniqueViolation(err)) {
        throw duplicateEntity('WAREHOUSE', 'code', input.code);
      }
      if (isPostgresForeignKeyViolation(err)) {
        throw entityNotFound('BRANCH', input.branchId);
      }
      throw err;
    }
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<void> {
    try {
      const deleted = await this.repository.delete(db, id);
      if (!deleted) throw entityNotFound('WAREHOUSE', id);
    } catch (err) {
      if (isPostgresForeignKeyViolation(err)) {
        throw new ConflictError(`Warehouse "${id}" has stock or documents recorded against it and cannot be deleted.`, {
          code: 'WAREHOUSE.IN_USE',
        });
      }
      throw err;
    }
  }

  /**
   * Migration 0158: a van is loaded from a plain, active warehouse (never another van, never itself).
   * Only a van names one.
   */
  private async assertLoadFrom(
    db: Kysely<TenantDatabase>,
    id: string | null,
    kind: Warehouse['kind'],
    loadFromWarehouseId: string | null,
  ): Promise<void> {
    if (!loadFromWarehouseId) return;
    if (kind !== 'van') {
      throw new BusinessRuleError('Only a van is loaded from another warehouse.', { code: 'WAREHOUSE.LOAD_FROM_VAN_ONLY' });
    }
    const source = await this.repository.findById(db, loadFromWarehouseId);
    if (!source) throw entityNotFound('WAREHOUSE', loadFromWarehouseId);
    if (source.id === id || source.kind === 'van' || !source.isActive) {
      throw new BusinessRuleError(`Warehouse "${source.name}" can't supply a van.`, {
        code: 'WAREHOUSE.LOAD_FROM_INVALID',
        params: { name: source.name },
      });
    }
  }

  /**
   * A warehouse becomes a van, or stops being one, only before any stock moved through it (its history and
   * reports would change meaning) and while no rep holds it as his van.
   */
  private async assertKindChangeable(db: Kysely<TenantDatabase>, warehouse: Warehouse): Promise<void> {
    const moved = await db
      .selectFrom('stock_movements as m')
      .innerJoin('warehouse_locations as l', 'l.id', 'm.location_id')
      .select('m.id')
      .where('l.warehouse_id', '=', warehouse.id)
      .limit(1)
      .executeTakeFirst();
    if (moved || (await vanByWarehouse(db, warehouse.id))) {
      throw new BusinessRuleError(`Warehouse "${warehouse.name}" already has stock movements or a rep; its kind can't change.`, {
        code: 'WAREHOUSE.KIND_LOCKED',
        params: { name: warehouse.name },
      });
    }
  }

  listLocations(db: Kysely<TenantDatabase>, warehouseId: string): Promise<WarehouseLocation[]> {
    return this.locations.listByWarehouseId(db, warehouseId);
  }

  async addLocation(
    db: Kysely<TenantDatabase>,
    warehouseId: string,
    input: { code: string; name: string; isActive?: boolean },
  ): Promise<WarehouseLocation> {
    await this.getById(db, warehouseId);
    try {
      return await this.locations.create(db, { warehouseId, ...input });
    } catch (err) {
      if (isPostgresUniqueViolation(err)) {
        throw new ConflictError(`A location with code "${input.code}" already exists in this warehouse.`, {
          code: 'WAREHOUSE_LOCATION.DUPLICATE_CODE_IN_WAREHOUSE',
          params: { code: input.code },
        });
      }
      throw err;
    }
  }

  async updateLocation(
    db: Kysely<TenantDatabase>,
    locationId: string,
    input: { code?: string; name?: string; isActive?: boolean },
  ): Promise<WarehouseLocation> {
    await this.assertNotDefault(db, locationId, (input.code !== undefined && input.code !== DEFAULT_LOCATION_CODE) || input.isActive === false);
    try {
      const updated = await this.locations.update(db, locationId, input);
      if (!updated) throw entityNotFound('WAREHOUSE_LOCATION', locationId);
      return updated;
    } catch (err) {
      if (isPostgresUniqueViolation(err)) {
        throw new ConflictError(`A location with code "${input.code}" already exists in this warehouse.`, {
          code: 'WAREHOUSE_LOCATION.DUPLICATE_CODE_IN_WAREHOUSE',
          params: { code: input.code ?? '' },
        });
      }
      throw err;
    }
  }

  async deleteLocation(db: Kysely<TenantDatabase>, locationId: string): Promise<void> {
    await this.assertNotDefault(db, locationId, true);
    try {
      const deleted = await this.locations.delete(db, locationId);
      if (!deleted) throw entityNotFound('WAREHOUSE_LOCATION', locationId);
    } catch (err) {
      if (isPostgresForeignKeyViolation(err)) {
        throw new ConflictError('Cannot delete a location that still has stock recorded against it.', {
          code: 'WAREHOUSE_LOCATION.HAS_STOCK',
        });
      }
      throw err;
    }
  }

  /**
   * Gap #29: deliveries, receipts and returns move stock through each warehouse's DEFAULT
   * location (found by its code), so its code can't change and it can't be deactivated or
   * deleted — renaming its display name is fine.
   */
  private async assertNotDefault(db: Kysely<TenantDatabase>, locationId: string, changesIdentity: boolean): Promise<void> {
    if (!changesIdentity) return;
    const location = await this.locations.findById(db, locationId);
    if (location?.code === DEFAULT_LOCATION_CODE) {
      throw new BusinessRuleError('The default location of a warehouse can’t be recoded, deactivated or deleted.', {
        code: 'WAREHOUSE_LOCATION.DEFAULT_LOCKED',
      });
    }
  }
}
