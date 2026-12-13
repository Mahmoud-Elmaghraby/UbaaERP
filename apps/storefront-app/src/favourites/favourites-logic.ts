/** Favourites are kept on the server; these keep the device's copy in step while a change is on its way. Pure. */

/** Newest first, as the server lists them; adding twice or removing what is not there changes nothing. */
export function withFavourite(ids: readonly string[], variantId: string, on: boolean): string[] {
  const rest = ids.filter((id) => id !== variantId);
  return on ? [variantId, ...rest] : rest;
}

