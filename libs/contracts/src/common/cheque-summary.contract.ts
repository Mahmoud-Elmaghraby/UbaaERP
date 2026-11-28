import { z } from 'zod';

/**
 * The cards above a cheque list (gap #59), per currency: cheques still open (in hand / issued and not cleared),
 * of which due within the coming week and overdue. Computed in SQL over everything the user may see.
 */
export const chequeSummarySchema = z.object({
  currency: z.string(),
  openCount: z.number().int(),
  openMinorUnits: z.string(),
  dueSoonMinorUnits: z.string(),
  overdueMinorUnits: z.string(),
});
export type ChequeSummaryDto = z.infer<typeof chequeSummarySchema>;
