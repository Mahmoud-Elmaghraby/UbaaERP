/**
 * Fuel consumption (migration 0161). Each fill-up's km per litre is measured from the vehicle's previous fill-up
 * that has an odometer reading: distance = this reading − that reading, over this fill-up's litres (the litres
 * put in replace what the distance burnt — the usual full-tank method). A fill-up without a reading, or the
 * first one, has no figure. A period's consumption adds the fill-ups that have one, so it is exact at the
 * period's edges too. Pure functions — the service feeds them every live fill-up of a vehicle.
 */
export interface FuelFill {
  id: string;
  date: string;
  /** Tie-breaker within a date (creation time, ISO). */
  sequence: string;
  liters: number;
  amountMinor: bigint;
  odometer: number | null;
}

export interface FuelFillEconomy {
  distanceKm: number | null;
  kmPerLiter: number | null;
}

/** Per fill-up distance and km per litre, keyed by id. */
export function fillEconomy(fills: readonly FuelFill[]): Map<string, FuelFillEconomy> {
  const ordered = [...fills].sort((a, b) => (a.date === b.date ? a.sequence.localeCompare(b.sequence) : a.date.localeCompare(b.date)));
  const out = new Map<string, FuelFillEconomy>();
  let previous: number | null = null;
  for (const fill of ordered) {
    if (fill.odometer === null) {
      out.set(fill.id, { distanceKm: null, kmPerLiter: null });
      continue;
    }
    const distance: number | null = previous === null ? null : round1(fill.odometer - previous);
    const usable = distance !== null && distance > 0 && fill.liters > 0;
    out.set(fill.id, { distanceKm: usable ? distance : null, kmPerLiter: usable ? round2(distance / fill.liters) : null });
    previous = fill.odometer;
  }
  return out;
}

export interface FuelTotals {
  fillUps: number;
  liters: number;
  amountMinor: bigint;
  distanceKm: number | null;
  kmPerLiter: number | null;
  /** Fuel cost per km over the fill-ups that have a distance, minor units rounded half up. */
  costPerKmMinor: bigint | null;
}

/** A set of fill-ups (a vehicle over a period) with their economy from fillEconomy(). */
export function fuelTotals(fills: readonly FuelFill[], economy: ReadonlyMap<string, FuelFillEconomy>): FuelTotals {
  let liters = 0;
  let amountMinor = 0n;
  let measuredKm = 0;
  let measuredLiters = 0;
  let measuredAmount = 0n;
  for (const fill of fills) {
    liters += fill.liters;
    amountMinor += fill.amountMinor;
    const e = economy.get(fill.id);
    if (e?.distanceKm) {
      measuredKm += e.distanceKm;
      measuredLiters += fill.liters;
      measuredAmount += fill.amountMinor;
    }
  }
  const hasDistance = measuredKm > 0;
  return {
    fillUps: fills.length,
    liters: round2(liters),
    amountMinor,
    distanceKm: hasDistance ? round1(measuredKm) : null,
    kmPerLiter: hasDistance && measuredLiters > 0 ? round2(measuredKm / measuredLiters) : null,
    costPerKmMinor: hasDistance ? divideHalfUp(measuredAmount * 10n, BigInt(Math.round(measuredKm * 10))) : null,
  };
}

function divideHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) return 0n;
  return (numerator * 2n + denominator) / (denominator * 2n);
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
