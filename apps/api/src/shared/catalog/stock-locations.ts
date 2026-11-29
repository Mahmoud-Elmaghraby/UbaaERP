/**
 * The warehouse location damaged / expired goods are kept in (gap #88, migration 0154): code DAMAGED, created by
 * Inventory the first time a sales return sends goods there. Never sold from — sales, POS and transfers take stock
 * from the warehouse's DEFAULT location — until written off by a stock adjustment or sent back to the supplier by a
 * purchase return «من التالف». Shared because Purchases reads it (reference data) to check a return's stock.
 */
export const DAMAGED_LOCATION_CODE = 'DAMAGED';
export const DAMAGED_LOCATION_NAME = 'تالف ومنتهي';

/** The stock-adjustment reason whose loss account a written-off customer return uses, by the goods' condition. */
export const WRITE_OFF_REASON_NAME: Record<'damaged' | 'expired', string> = {
  damaged: 'تالف / هالك',
  expired: 'منتهي الصلاحية',
};
