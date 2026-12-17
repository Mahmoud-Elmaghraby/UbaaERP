import { z } from 'zod';

/** Sales representative (مندوب مبيعات). */
export const salesRepSchema = z.object({
  id: z.guid(),
  code: z.string(),
  name: z.string(),
  phone: z.string().nullable(),
  /** The system user this rep logs in as (optional). */
  userId: z.guid().nullable(),
  userName: z.string().nullable(),
  /** The linked user has a cash box of his own (users.default_treasury_id); without it his receipts default to the branch's treasury (gap #115). */
  userHasBox: z.boolean().default(false),
  /** The HR employee this rep is (optional). */
  employeeId: z.guid().nullable().default(null),
  employeeName: z.string().nullable().default(null),
  /** Migration 0157: the rep's commission plan (one at a time). */
  commissionPlanId: z.guid().nullable().default(null),
  commissionPlanName: z.string().nullable().default(null),
  /** Migration 0158: the rep's van (a warehouse of kind 'van'). */
  vanWarehouseId: z.guid().nullable().default(null),
  vanWarehouseName: z.string().nullable().default(null),
  isActive: z.boolean(),
});
export type SalesRepDto = z.infer<typeof salesRepSchema>;

export const saveSalesRepSchema = z.object({
  code: z.string().trim().min(1).max(30),
  name: z.string().trim().min(1).max(80),
  phone: z.string().trim().max(30).nullable().optional(),
  userId: z.guid().nullable().optional(),
  employeeId: z.guid().nullable().optional(),
  /** Left out → unchanged. */
  commissionPlanId: z.guid().nullable().optional(),
  /** Left out → unchanged. */
  vanWarehouseId: z.guid().nullable().optional(),
  isActive: z.boolean().optional(),
});
export type SaveSalesRepDto = z.infer<typeof saveSalesRepSchema>;

/** Sales analysis report (GET /sales-reports/analysis). */
export const salesAnalysisGroupBySchema = z.enum(['rep', 'item', 'product', 'category', 'option', 'customer', 'cashier', 'channel', 'month']);
export type SalesAnalysisGroupByDto = z.infer<typeof salesAnalysisGroupBySchema>;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const salesAnalysisQuerySchema = z.object({
  groupBy: salesAnalysisGroupBySchema.default('rep'),
  fromDate: isoDate.optional(),
  toDate: isoDate.optional(),
  salesRepId: z.guid().optional(),
  customerId: z.guid().optional(),
  /** groupBy 'option': the option to group by ("المقاس", "اللون"…). */
  optionName: z.string().trim().min(1).max(60).optional(),
  salesChannelId: z.guid().optional(),
  /** Only this branch's invoices and credit notes (migration 0130). */
  branchId: z.guid().optional(),
  /** Comma-separated: a user limited to several branches (set by the API). */
  branchIds: z.string().optional(),
});
export type SalesAnalysisQueryDto = z.infer<typeof salesAnalysisQuerySchema>;

export const salesAnalysisRowSchema = z.object({
  /** Rep / variant / customer id, or YYYY-MM; null = "no rep". */
  key: z.string().nullable(),
  label: z.string(),
  /** Item code / SKU (group by item only). */
  secondaryLabel: z.string().nullable(),
  /** Base-unit quantity sold net of returns (group by item only). */
  quantity: z.number().nullable(),
  /** Invoices net of tax − credit notes, minor units. */
  netSalesMinorUnits: z.string(),
  costOfGoodsSoldMinorUnits: z.string(),
  grossProfitMinorUnits: z.string(),
  /** Gross profit ÷ net sales × 100, two decimals; null when net sales is zero. */
  marginPercent: z.number().nullable(),
  invoiceCount: z.number().int(),
  /** groupBy 'channel': the platform fees settled in the period (commission, shipping, ads…), and profit after them. */
  feesMinorUnits: z.string().nullable().default(null),
  netProfitMinorUnits: z.string().nullable().default(null),
});
export type SalesAnalysisRowDto = z.infer<typeof salesAnalysisRowSchema>;

export const salesAnalysisReportSchema = z.object({
  groupBy: salesAnalysisGroupBySchema,
  fromDate: z.string().nullable(),
  toDate: z.string().nullable(),
  currency: z.string(),
  rows: z.array(salesAnalysisRowSchema),
  totals: salesAnalysisRowSchema.omit({ key: true, label: true, secondaryLabel: true, quantity: true }),
  /** The option names in use (for the size / colour picker). */
  optionNames: z.array(z.string()).default([]),
  /** Documents in another currency than the company's — left out of the figures. */
  excludedForeignCurrencyDocuments: z.number().int(),
});
export type SalesAnalysisReportDto = z.infer<typeof salesAnalysisReportSchema>;

/** Collections per rep (GET /sales-reports/collections, gap #95): posted, not-voided receipts by collector. */
export const collectionsReportQuerySchema = z.object({
  fromDate: isoDate.optional(),
  toDate: isoDate.optional(),
});
export type CollectionsReportQueryDto = z.infer<typeof collectionsReportQuerySchema>;

export const collectionsReportRowSchema = z.object({
  /** The collector rep; null = receipts with no collector. */
  salesRepId: z.guid().nullable(),
  label: z.string(),
  receiptCount: z.number().int(),
  totalMinorUnits: z.string(),
  cashMinorUnits: z.string(),
  chequeMinorUnits: z.string(),
  /** Bank transfer, card and other. */
  otherMinorUnits: z.string(),
  allocatedMinorUnits: z.string(),
  unallocatedMinorUnits: z.string(),
});
export type CollectionsReportRowDto = z.infer<typeof collectionsReportRowSchema>;

export const collectionsReportSchema = z.object({
  fromDate: z.string().nullable(),
  toDate: z.string().nullable(),
  currency: z.string(),
  rows: z.array(collectionsReportRowSchema),
  totals: collectionsReportRowSchema.omit({ salesRepId: true, label: true }),
  /** Receipts in another currency than the company's — left out of the figures. */
  excludedForeignCurrencyReceipts: z.number().int(),
});
export type CollectionsReportDto = z.infer<typeof collectionsReportSchema>;
