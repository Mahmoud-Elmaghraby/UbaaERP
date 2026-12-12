/**
 * Arabic-tolerant matching for the catalogue search: shop owners type "اكياس" for "أكياس" and "ميه" for "مية".
 * Folds hamza forms of alef, alef maqsura, ta marbuta and diacritics, and lower-cases Latin.
 */
export function normalizeArabic(text: string): string {
  return text
    .toLowerCase()
    .replace(/[ً-ْـ]/g, '') // tashkeel + tatweel
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Every word of the query must appear in the name, in any order. */
export function matchesQuery(name: string, query: string): boolean {
  const q = normalizeArabic(query);
  if (!q) return true;
  const n = normalizeArabic(name);
  return q.split(' ').every((word) => n.includes(word));
}
