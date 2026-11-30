import { fillEconomy, fuelTotals, type FuelFill } from './fuel-economy';

const fill = (id: string, date: string, liters: number, odometer: number | null, amount = 1000n): FuelFill => ({
  id,
  date,
  sequence: `${date}T00:00:00Z`,
  liters,
  amountMinor: amount,
  odometer,
});

describe('fuel economy', () => {
  it('measures each fill-up from the previous reading', () => {
    const e = fillEconomy([fill('b', '2026-11-05', 40, 10_400), fill('a', '2026-11-01', 50, 10_000), fill('c', '2026-11-09', 25, 10_900)]);
    expect(e.get('a')).toEqual({ distanceKm: null, kmPerLiter: null });
    expect(e.get('b')).toEqual({ distanceKm: 400, kmPerLiter: 10 });
    expect(e.get('c')).toEqual({ distanceKm: 500, kmPerLiter: 20 });
  });

  it('skips a fill-up without a reading but keeps measuring from the last one', () => {
    const e = fillEconomy([fill('a', '2026-11-01', 50, 10_000), fill('b', '2026-11-03', 20, null), fill('c', '2026-11-05', 30, 10_600)]);
    expect(e.get('b')).toEqual({ distanceKm: null, kmPerLiter: null });
    expect(e.get('c')).toEqual({ distanceKm: 600, kmPerLiter: 20 });
  });

  it('ignores a zero distance', () => {
    const e = fillEconomy([fill('a', '2026-11-01', 50, 10_000), fill('b', '2026-11-01', 5, 10_000)]);
    expect(e.get('b')).toEqual({ distanceKm: null, kmPerLiter: null });
  });

  it('totals a period from the measured fill-ups only', () => {
    const fills = [fill('a', '2026-11-01', 50, 10_000, 5000n), fill('b', '2026-11-05', 40, 10_400, 4000n), fill('c', '2026-11-09', 25, 10_900, 2500n)];
    const totals = fuelTotals(fills, fillEconomy(fills));
    expect(totals.fillUps).toBe(3);
    expect(totals.liters).toBe(115);
    expect(totals.amountMinor).toBe(11_500n);
    expect(totals.distanceKm).toBe(900);
    expect(totals.kmPerLiter).toBe(13.85); // 900 km / 65 l
    expect(totals.costPerKmMinor).toBe(7n); // 6500 / 900 = 7.2 → 7
  });

  it('has no consumption without two readings', () => {
    const fills = [fill('a', '2026-11-01', 50, null)];
    expect(fuelTotals(fills, fillEconomy(fills))).toMatchObject({ distanceKm: null, kmPerLiter: null, costPerKmMinor: null });
  });
});
