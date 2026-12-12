import { sfCatalogSchema } from '@erp-platform/contracts';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/api';

export const useCatalog = () =>
  useQuery({ queryKey: ['catalog'], queryFn: () => api.get('/app/v1/catalog', { schema: sfCatalogSchema }), staleTime: 5 * 60_000 });
