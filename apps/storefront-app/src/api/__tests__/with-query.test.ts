import { withQuery } from '../with-query';

describe('withQuery', () => {
  it('adds only the values that are set, URL-encoded', () => {
    expect(withQuery('/x', {})).toBe('/x');
    expect(withQuery('/x', { a: undefined, b: null, c: '' })).toBe('/x');
    expect(withQuery('/x', { q: 'شاي & سكر', limit: 30, cursor: undefined })).toBe(`/x?q=${encodeURIComponent('شاي & سكر')}&limit=30`);
  });
});
