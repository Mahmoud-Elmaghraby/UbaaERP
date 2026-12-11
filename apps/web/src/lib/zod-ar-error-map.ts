import { z } from 'zod';
import i18next from 'i18next';

/**
 * A single global Arabic error map for every Zod validation issue in the
 * frontend (CLAUDE.md §9.1 — i18n-ready from the start; mirrors the
 * backend's own error-i18n foundation in
 * apps/api/src/shared/errors/error-messages.ar.ts / domain-errors.ts).
 *
 * Registered once via `z.config({ customError })` (Zod 4) (see `installArZodErrorMap` below),
 * so every existing and future react-hook-form + zodResolver schema across
 * the whole app renders a friendly Arabic message automatically — zero
 * changes needed to any individual form or contract schema. An issue that
 * already carries an explicit message (e.g. `z.string().min(1, 'custom')`,
 * or a `.refine()`/`.superRefine()` call that supplies its own message)
 * always wins over this map — Zod only falls back to the global error map
 * when the issue has no explicit message of its own, so this is additive,
 * not a replacement for anywhere a form already sets a deliberate message.
 *
 * Deliberately uses the raw `i18next` singleton (not the app's own
 * `../i18n` wrapper) to avoid a circular import — `../i18n/index.ts` is
 * what calls `installArZodErrorMap()`, and both modules end up sharing the
 * exact same i18next instance regardless of which import path is used,
 * since i18next itself is a module-level singleton.
 */
export const arZodErrorMap: z.core.$ZodErrorMap = (issue) => {
  const t = i18next.t.bind(i18next);

  switch (issue.code) {
    case 'invalid_type':
      // A missing/undefined required field reads as "required", not as a
      // more technical "wrong type" message — this is by far the most
      // common case (an untouched, still-empty required field).
      if (issue.input === undefined || issue.input === null) return t('validation.required');
      return t('validation.invalidType');

    case 'invalid_format':
      switch (issue.format) {
        case 'email':
          return t('validation.invalidEmail');
        case 'url':
          return t('validation.invalidUrl');
        case 'uuid':
        case 'guid':
          // Almost always an unselected <Select> bound to a z.guid() field,
          // not free text — "choose a valid value" reads correctly for that case.
          return t('validation.invalidUuid');
        case 'date':
        case 'datetime':
          return t('validation.invalidDate');
        default:
          return t('validation.invalidString');
      }

    case 'too_small':
      if (issue.origin === 'string') {
        // minimum === 1 on a string is really "required" in practice
        // (every empty-string-not-allowed field in this codebase), not a
        // meaningful length constraint worth stating as a number.
        return Number(issue.minimum) === 1
          ? t('validation.required')
          : t('validation.tooShort', { minLength: String(issue.minimum) });
      }
      if (issue.origin === 'array' || issue.origin === 'set') {
        return t('validation.tooFewItems', { minItems: String(issue.minimum) });
      }
      if (issue.origin === 'number' || issue.origin === 'bigint') {
        return t('validation.numberTooSmall', { min: String(issue.minimum) });
      }
      return t('validation.default');

    case 'too_big':
      if (issue.origin === 'string') return t('validation.tooLong', { maxLength: String(issue.maximum) });
      if (issue.origin === 'array' || issue.origin === 'set') {
        return t('validation.tooManyItems', { maxItems: String(issue.maximum) });
      }
      if (issue.origin === 'number' || issue.origin === 'bigint') {
        return t('validation.numberTooBig', { max: String(issue.maximum) });
      }
      return t('validation.default');

    case 'invalid_value':
      return t('validation.invalidEnum');

    case 'not_multiple_of':
      return t('validation.notMultipleOf', { multipleOf: String(issue.divisor) });

    default:
      // Includes a .refine()/.superRefine() with no message of its own: no
      // generic Arabic text can describe an arbitrary custom rule, so this
      // never surfaces Zod's English default ("Invalid input").
      return t('validation.default');
  }
};

/** Call once, at app startup, before any form can mount. */
export function installArZodErrorMap(): void {
  z.config({ customError: arZodErrorMap });
}
