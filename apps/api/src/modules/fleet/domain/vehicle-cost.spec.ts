import { costKindOf, kmInPeriod, perKm } from './vehicle-cost';

describe('vehicle cost', () => {
  const kinds = { fuel: 'f', maintenance: 'm', licence: 'l', rent: 'r', depreciation: ['d1', 'd2'] };

  it('classifies accounts by the fleet items and depreciation accounts', () => {
    expect(costKindOf('f', kinds)).toBe('fuel');
    expect(costKindOf('r', kinds)).toBe('rent');
    expect(costKindOf('d2', kinds)).toBe('depreciation');
    expect(costKindOf('x', kinds)).toBe('other');
  });

  it('measures km from the last reading before the period to the last one inside it', () => {
    const readings = [
      { date: '2026-01-20', reading: 1000 },
      { date: '2026-02-05', reading: 1400 },
      { date: '2026-02-25', reading: 2100 },
      { date: '2026-03-02', reading: 2300 },
    ];
    expect(kmInPeriod(readings, '2026-02-01', '2026-02-28')).toBe(1100);
  });

  it('uses the first reading inside the period when there is none before', () => {
    expect(kmInPeriod([{ date: '2026-02-05', reading: 1400 }, { date: '2026-02-25', reading: 2100 }], '2026-02-01', '2026-02-28')).toBe(700);
    expect(kmInPeriod([{ date: '2026-02-05', reading: 1400 }], '2026-02-01', '2026-02-28')).toBeNull();
    expect(kmInPeriod([], '2026-02-01', '2026-02-28')).toBeNull();
  });

  it('rounds the cost per km half up', () => {
    expect(perKm(100000n, 300)).toBe('333');
    expect(perKm(100n, 0.4)).toBe('250');
    expect(perKm(100n, null)).toBeNull();
  });
});
