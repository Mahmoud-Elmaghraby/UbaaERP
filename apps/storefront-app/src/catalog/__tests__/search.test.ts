import { matchesQuery, normalizeArabic } from '../search';

describe('catalogue search', () => {
  it('folds hamza, alef maqsura, ta marbuta and tashkeel', () => {
    expect(normalizeArabic('أكياس')).toBe(normalizeArabic('اكياس'));
    expect(normalizeArabic('مية')).toBe(normalizeArabic('ميه'));
    expect(normalizeArabic('حلوى')).toBe(normalizeArabic('حلوي'));
    expect(normalizeArabic('شُوكُولَاتَة')).toBe(normalizeArabic('شوكولاته'));
  });

  it('matches every word in any order, case-insensitive', () => {
    expect(matchesQuery('العبد فول سوداني بالشوكولاتة 45 جم', 'شوكولاته فول')).toBe(true);
    expect(matchesQuery('Pepsi 1L', 'pepsi')).toBe(true);
    expect(matchesQuery('العبد فول سوداني', 'بندق')).toBe(false);
    expect(matchesQuery('أي حاجة', '  ')).toBe(true);
  });
});
