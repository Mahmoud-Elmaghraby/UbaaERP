import { resolveReturnHandling } from './sales-return.entity';

describe('resolveReturnHandling (gap #88)', () => {
  it('defaults to sellable goods back in stock', () => {
    expect(resolveReturnHandling(undefined, undefined)).toEqual({ condition: 'sellable', disposition: 'restock' });
    expect(resolveReturnHandling('sellable', 'restock')).toEqual({ condition: 'sellable', disposition: 'restock' });
  });

  it('damaged / expired goods go to the damaged location unless written off', () => {
    expect(resolveReturnHandling('damaged', undefined)).toEqual({ condition: 'damaged', disposition: 'quarantine' });
    expect(resolveReturnHandling('expired', 'write_off')).toEqual({ condition: 'expired', disposition: 'write_off' });
  });

  it('refuses sellable goods kept apart or written off, and damaged goods back in stock', () => {
    expect(resolveReturnHandling('sellable', 'write_off')).toBeNull();
    expect(resolveReturnHandling('sellable', 'quarantine')).toBeNull();
    expect(resolveReturnHandling('damaged', 'restock')).toBeNull();
  });
});
