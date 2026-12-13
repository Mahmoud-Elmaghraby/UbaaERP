import { normalizeArabic } from '../search';

describe('catalogue search', () => {
  it('folds hamza, alef maqsura, ta marbuta and tashkeel', () => {
    expect(normalizeArabic('أكياس')).toBe(normalizeArabic('اكياس'));
    expect(normalizeArabic('مية')).toBe(normalizeArabic('ميه'));
    expect(normalizeArabic('حلوى')).toBe(normalizeArabic('حلوي'));
    expect(normalizeArabic('شُوكُولَاتَة')).toBe(normalizeArabic('شوكولاته'));
  });

});
