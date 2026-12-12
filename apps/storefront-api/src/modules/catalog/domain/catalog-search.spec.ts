import { nextCursor, normalizeArabic, offsetFromCursor, searchPatterns } from './catalog-search';

describe('catalog search', () => {
  it('folds Arabic spelling variants and Latin case', () => {
    expect(normalizeArabic('  أكياس  مِيّة كبيرة ')).toBe('اكياس ميه كبيره');
    expect(normalizeArabic('M&Ms')).toBe('m&ms');
  });

  it('makes one escaped LIKE pattern per word, at most six', () => {
    expect(searchPatterns('شوكولاتة 45%')).toEqual(['%شوكولاته%', '%45\\%%']);
    expect(searchPatterns('  ')).toEqual([]);
    expect(searchPatterns(undefined)).toEqual([]);
    expect(searchPatterns('a b c d e f g h')).toHaveLength(6);
  });

  it('pages by offset; one extra row read tells whether more follow', () => {
    expect(offsetFromCursor(undefined)).toBe(0);
    expect(offsetFromCursor('60')).toBe(60);
    expect(nextCursor(0, 30, 31)).toBe('30');
    expect(nextCursor(30, 30, 30)).toBeNull();
  });
});
