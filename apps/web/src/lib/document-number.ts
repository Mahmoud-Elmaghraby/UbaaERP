/** A draft's temporary reference (gaps #72 / #73, migrations 0152 / 0153): DRAFT-000012 until the official number. */
const DRAFT_REFERENCE = /^DRAFT-0*(\d+)$/;

/** A document number as shown: a draft's temporary reference reads «مسودة 12». */
export function documentNumberLabel(documentNumber: string, t: (key: string, options?: Record<string, unknown>) => string): string {
  const draft = DRAFT_REFERENCE.exec(documentNumber);
  return draft ? t('documents.draftReference', { number: draft[1] }) : documentNumber;
}
