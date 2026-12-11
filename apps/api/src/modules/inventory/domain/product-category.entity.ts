export interface ProductCategory {
  id: string;
  name: string;
  /** null = top-level category. */
  parentId: string | null;
  isActive: boolean;
  /** Migration 0135: posting accounts; null = the parent's, else the accounting-settings default. */
  revenueAccountId: string | null;
  cogsAccountId: string | null;
  inventoryAccountId: string | null;
  /** Migration 0168: expense account of the category's service items on purchase invoices. */
  purchaseExpenseAccountId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateProductCategoryInput {
  name: string;
  parentId?: string | null;
  isActive?: boolean;
  revenueAccountId?: string | null;
  cogsAccountId?: string | null;
  inventoryAccountId?: string | null;
  purchaseExpenseAccountId?: string | null;
}

export type UpdateProductCategoryInput = Partial<CreateProductCategoryInput>;

export interface ProductBrand {
  id: string;
  name: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateProductBrandInput {
  name: string;
  isActive?: boolean;
}

export type UpdateProductBrandInput = Partial<CreateProductBrandInput>;
