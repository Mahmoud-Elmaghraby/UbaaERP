import { z } from 'zod';
import { updateCustomerSchema, updateOf } from '@erp-platform/contracts';
import { ZodValidationPipe } from './zod-validation.pipe';

/**
 * Zod 4 applies a field's `.default()` even when the field is optional, so an update schema made
 * with a plain `.partial()` would fill every left-out field with its create-time default. updateOf()
 * drops the defaults: a PATCH changes only what it names.
 */
describe('updateOf (PATCH schemas under Zod 4)', () => {
  const create = z.object({ name: z.string(), repId: z.guid().nullable().default(null), active: z.boolean().default(true) });

  it('shows the hazard: a plain partial() fills the defaults in', () => {
    expect(create.partial().parse({ name: 'x' })).toEqual({ name: 'x', repId: null, active: true });
  });

  it('leaves out every field the request left out', () => {
    expect(updateOf(create.partial()).parse({ name: 'x' })).toEqual({ name: 'x' });
    expect(updateOf(create.partial()).parse({})).toEqual({});
  });

  it('keeps what the request sends, null included', () => {
    expect(updateOf(create.partial()).parse({ repId: null, active: false })).toEqual({ repId: null, active: false });
  });

  it('still validates the fields it keeps', () => {
    expect(updateOf(create.partial()).safeParse({ active: 'yes' }).success).toBe(false);
  });

  it("a customer PATCH that names only the name keeps the rep and group as they are", () => {
    const body = new ZodValidationPipe(updateCustomerSchema).transform({ name: 'عميل' }) as Record<string, unknown>;
    expect(body).toEqual({ name: 'عميل' });
    expect('salesRepId' in body).toBe(false);
    expect('customerGroupId' in body).toBe(false);
  });

  it('accepts the seeded fixed ids that strict uuid() would refuse', () => {
    expect(z.guid().safeParse('00000000-0000-0000-0000-000000000001').success).toBe(true);
  });
});
