import { z } from 'zod';

/**
 * An update (PATCH) schema made from a create schema's `.partial()`. Zod 4 applies a field's
 * `.default()` even when the field is optional, so a plain `.partial()` would fill every field the
 * request left out with its create-time default (e.g. clear a customer's rep to null). Here each
 * left-out field stays absent: the defaults are dropped, the types are unchanged.
 */
export function updateOf<S extends z.ZodObject>(partial: S): S {
  const shape: Record<string, z.ZodType> = {};
  for (const [key, field] of Object.entries(partial.shape as Record<string, z.ZodType>)) {
    const inner = field instanceof z.ZodOptional ? (field.unwrap() as z.ZodType) : field;
    shape[key] = inner instanceof z.ZodDefault ? (inner.removeDefault() as z.ZodType).optional() : field;
  }
  return partial.extend(shape) as unknown as S;
}
