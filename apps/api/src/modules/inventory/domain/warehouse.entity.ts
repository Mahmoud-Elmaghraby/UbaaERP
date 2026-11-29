/** Migration 0158: a plain warehouse or a sales rep's van. */
export type WarehouseKind = 'standard' | 'van';

export interface Warehouse {
  id: string;
  name: string;
  code: string;
  address: string | null;
  branchId: string | null;
  isActive: boolean;
  kind: WarehouseKind;
  /** A van's default source warehouse for load requests. */
  loadFromWarehouseId: string | null;
  customFields: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateWarehouseInput {
  name: string;
  code: string;
  address?: string | null;
  branchId?: string | null;
  isActive?: boolean;
  kind?: WarehouseKind;
  loadFromWarehouseId?: string | null;
  customFields?: Record<string, unknown>;
}

export interface UpdateWarehouseInput {
  name?: string;
  code?: string;
  address?: string | null;
  branchId?: string | null;
  isActive?: boolean;
  kind?: WarehouseKind;
  loadFromWarehouseId?: string | null;
  customFields?: Record<string, unknown>;
}
