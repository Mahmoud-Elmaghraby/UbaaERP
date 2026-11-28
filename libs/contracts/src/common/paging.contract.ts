import { z } from 'zod';

/**
 * Server-side paging for large lists (pre-go-live gaps #59 / #83, user decision 2026-11-28): newest first, 50 a
 * page by default, with the total count and totals for the whole filtered result — never a silent cap.
 */
export const LIST_PAGE_DEFAULT_SIZE = 50;
export const LIST_PAGE_MAX_SIZE = 200;

export const pageQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(LIST_PAGE_MAX_SIZE).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  /** Free-text search (number, party name…), per list. */
  q: z.string().trim().max(100).optional(),
});
export type PageQueryDto = z.infer<typeof pageQuerySchema>;

/** Money totals of the whole filtered result, one row per currency. */
export const pageCurrencyTotalsSchema = z.object({
  currency: z.string(),
  count: z.number().int(),
  totalMinorUnits: z.string(),
  outstandingMinorUnits: z.string(),
});
export type PageCurrencyTotalsDto = z.infer<typeof pageCurrencyTotalsSchema>;

/** One page of `item` plus the size of the whole result. */
export function pageSchema<T extends z.ZodTypeAny>(item: T) {
  return z.object({
    items: z.array(item),
    total: z.number().int(),
    limit: z.number().int(),
    offset: z.number().int(),
    totals: z.array(pageCurrencyTotalsSchema),
  });
}
export interface PageDto<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
  totals: PageCurrencyTotalsDto[];
}

/** The filters every server-paged document list takes (phase 3): status tab, party, document dates, branch, search. */
export const documentPageQuerySchema = pageQuerySchema.extend({
  status: z.string().max(40).optional(),
  customerId: z.string().uuid().optional(),
  supplierId: z.string().uuid().optional(),
  fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  branchId: z.string().uuid().optional(),
});
export type DocumentPageQueryDto = z.infer<typeof documentPageQuerySchema>;

/** A page of documents with a count per status (key `all` = every status) for the list's tabs. */
export function documentPageSchema<T extends z.ZodTypeAny>(item: T) {
  return pageSchema(item).extend({ statusCounts: z.record(z.string(), z.number().int()) });
}
export interface DocumentPageDto<T> extends PageDto<T> {
  statusCounts: Record<string, number>;
}


/** The products list (gap #59): the document-list filters plus a category (its sub-categories included). */
export const productPageQuerySchema = documentPageQuerySchema.extend({
  categoryId: z.string().uuid().optional(),
});
export type ProductPageQueryDto = z.infer<typeof productPageQuerySchema>;
