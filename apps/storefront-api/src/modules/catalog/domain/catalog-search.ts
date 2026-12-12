/**
 * Catalogue search on the server (the app no longer loads the whole catalogue). Shop owners type "اكياس" for "أكياس"
 * and "ميه" for "مية": the query and the names are folded the same way here and in SQL (FOLD_SQL). Pure.
 */
export function normalizeArabic(text: string): string {
  return text
    .toLowerCase()
    .replace(/[ً-ْـ]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The query's words, folded, each ready for `LIKE ... ESCAPE '\'`; empty = no search. At most 6 words. */
export function searchPatterns(query: string | undefined): string[] {
  const q = normalizeArabic(query ?? '');
  if (!q) return [];
  return q
    .split(' ')
    .slice(0, 6)
    .map((w) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
}

/** Folds a SQL text expression the way normalizeArabic folds the query (lower-case, tashkeel, hamza, ya, ta marbuta). */
export const foldSql = (expr: string): string =>
  `translate(regexp_replace(lower(${expr}), '[\\u064B-\\u0652\\u0640]', '', 'g'), 'أإآٱىةؤئ', 'اااايهوي')`;

/** Page cursors are plain offsets: the catalogue is a few thousand rows at most, ordered by the shop's own sort. */
export const offsetFromCursor = (cursor: string | undefined): number => (cursor ? Number(cursor) : 0);
export const nextCursor = (offset: number, limit: number, got: number): string | null => (got > limit ? String(offset + limit) : null);
