import { sfFavouritesSchema, type SfFavouritesDto } from '@erp-platform/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/api';
import { withFavourite } from './favourites-logic';

const KEY = ['favourites'] as const;

export const useFavourites = () =>
  useQuery({ queryKey: KEY, queryFn: () => api.get('/app/v1/favourites', { schema: sfFavouritesSchema }), staleTime: 5 * 60_000 });

/** Marks or unmarks at once on the screen; goes back if the server refuses, then re-reads the server's list. */
export function useToggleFavourite() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ variantId, on }: { variantId: string; on: boolean }) =>
      on ? api.put(`/app/v1/favourites/${variantId}`) : api.delete(`/app/v1/favourites/${variantId}`),
    onMutate: async ({ variantId, on }) => {
      await client.cancelQueries({ queryKey: KEY });
      const before = client.getQueryData<SfFavouritesDto>(KEY);
      client.setQueryData<SfFavouritesDto>(KEY, { variantIds: withFavourite(before?.variantIds ?? [], variantId, on) });
      return { before };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.before) client.setQueryData(KEY, ctx.before);
    },
    onSettled: () => client.invalidateQueries({ queryKey: KEY }),
  });
}
