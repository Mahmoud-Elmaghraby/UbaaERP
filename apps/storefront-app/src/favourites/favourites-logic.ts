/** Favourites are kept on the server; these keep the device's copy in step while a change is on its way. Pure. */

/** Newest first, as the server lists them; adding twice or removing what is not there changes nothing. */
export function withFavourite(ids: readonly string[], variantId: string, on: boolean): string[] {
  const rest = ids.filter((id) => id !== variantId);
  return on ? [variantId, ...rest] : rest;
}

/** The catalogue items the customer marked, in the catalogue's own order. */
export function onlyFavourites<T extends { variantId: string }>(items: readonly T[], ids: readonly string[]): T[] {
  const set = new Set(ids);
  return items.filter((i) => set.has(i.variantId));
}
