import { onlyFavourites, withFavourite } from '../favourites-logic';

describe('favourites', () => {
  it('adds newest first, once; removes', () => {
    expect(withFavourite(['a', 'b'], 'c', true)).toEqual(['c', 'a', 'b']);
    expect(withFavourite(['a', 'b'], 'b', true)).toEqual(['b', 'a']);
    expect(withFavourite(['a', 'b'], 'a', false)).toEqual(['b']);
    expect(withFavourite(['a'], 'x', false)).toEqual(['a']);
  });

  it('keeps the catalogue order and skips favourites no longer in it', () => {
    const items = [{ variantId: 'a' }, { variantId: 'b' }, { variantId: 'c' }];
    expect(onlyFavourites(items, ['c', 'gone', 'a'])).toEqual([{ variantId: 'a' }, { variantId: 'c' }]);
  });
});
