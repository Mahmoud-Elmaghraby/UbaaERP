/**
 * Cost per vehicle (migration 0162): the pure parts of the report — which kind an account is, km driven in a period
 * from the odometer log, cost per km. No database.
 */
export type VehicleCostKind = 'fuel' | 'maintenance' | 'licence' | 'rent' | 'depreciation' | 'other';

export interface CostAccountKinds {
  fuel: string | null;
  maintenance: string | null;
  licence: string | null;
  rent: string | null;
  depreciation: string[];
}

export function costKindOf(accountId: string, kinds: CostAccountKinds): VehicleCostKind {
  if (accountId === kinds.fuel) return 'fuel';
  if (accountId === kinds.maintenance) return 'maintenance';
  if (accountId === kinds.licence) return 'licence';
  if (accountId === kinds.rent) return 'rent';
  if (kinds.depreciation.includes(accountId)) return 'depreciation';
  return 'other';
}

/**
 * Km driven from `from` to `to`: the highest reading up to `to` minus the highest reading before `from` (or, with
 * none before, the lowest reading inside the period). Null with fewer than two points to compare.
 */
export function kmInPeriod(readings: Array<{ date: string; reading: number }>, from: string, to: string): number | null {
  const upTo = readings.filter((r) => r.date <= to);
  if (upTo.length === 0) return null;
  const before = upTo.filter((r) => r.date < from);
  const inside = upTo.filter((r) => r.date >= from);
  if (inside.length === 0) return null;
  const end = Math.max(...upTo.map((r) => r.reading));
  const start = before.length > 0 ? Math.max(...before.map((r) => r.reading)) : inside.length >= 2 ? Math.min(...inside.map((r) => r.reading)) : null;
  if (start === null) return null;
  return Math.max(0, Math.round((end - start) * 10) / 10);
}

/** Cost per km in minor units, rounded half up; null without km. */
export function perKm(totalMinor: bigint, km: number | null): string | null {
  if (!km || km <= 0) return null;
  const tenths = BigInt(Math.round(km * 10));
  if (tenths === 0n) return null;
  const scaled = totalMinor * 10n;
  const q = scaled / tenths;
  const r = scaled % tenths;
  return (r * 2n >= tenths ? q + 1n : q).toString();
}
