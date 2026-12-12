import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RotateCcw } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SfPanelOrderDto } from '@erp-platform/contracts';
import { Badge, Button, Card, EmptyState, Skeleton, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tabs, TabsList, TabsTrigger, toast } from '@erp-platform/ui';
import { api, errorText } from '../lib/api';
import { formatDateTime, formatMoney } from '../lib/format';
import { Page } from './page';

const FILTERS = ['all', 'failed', 'pending', 'sent'] as const;
const PUSH_VARIANT = { pending: 'neutral', sent: 'success', failed: 'danger' } as const;

export function OrdersPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('all');
  const orders = useQuery({
    queryKey: ['orders', filter],
    queryFn: () => api.get<SfPanelOrderDto[]>(`/panel/v1/orders${filter === 'all' ? '' : `?pushState=${filter}`}`),
    refetchInterval: 15_000,
  });
  const retry = useMutation({
    mutationFn: (id: string) => api.post<void>(`/panel/v1/orders/${id}/retry-push`),
    onSuccess: () => {
      toast.success(t('orders.retried'));
      void queryClient.invalidateQueries({ queryKey: ['orders'] });
    },
    onError: (err) => toast.error(errorText(err)),
  });
  const rows = orders.data ?? [];

  return (
    <Page title={t('orders.title')} hint={t('orders.hint')}>
      <Tabs value={filter} onValueChange={(v) => setFilter(v as typeof filter)}>
        <TabsList>
          {FILTERS.map((f) => (
            <TabsTrigger key={f} value={f}>
              {f === 'all' ? t('orders.all') : t(`orders.pushStates.${f}`)}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <Card className="overflow-hidden">
        {orders.isLoading ? (
          <Skeleton className="m-4 h-24" />
        ) : orders.isError ? (
          <EmptyState className="py-10" title={errorText(orders.error)} />
        ) : rows.length === 0 ? (
          <EmptyState className="py-10" title={t('common.empty')} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('orders.number')}</TableHead>
                <TableHead>{t('orders.when')}</TableHead>
                <TableHead>{t('orders.customer')}</TableHead>
                <TableHead>{t('orders.total')}</TableHead>
                <TableHead>{t('orders.status')}</TableHead>
                <TableHead>{t('orders.push')}</TableHead>
                <TableHead>{t('orders.sourceNumber')}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((o) => (
                <TableRow key={o.id}>
                  <TableCell dir="ltr" className="whitespace-nowrap text-end font-medium">
                    {o.number}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-xs">{formatDateTime(o.createdAt)}</TableCell>
                  <TableCell>{o.customerName}</TableCell>
                  <TableCell dir="ltr" className="whitespace-nowrap text-end">
                    {formatMoney(o.total)}
                  </TableCell>
                  <TableCell>{t(`orders.statuses.${o.status}`)}</TableCell>
                  <TableCell>
                    <Badge variant={PUSH_VARIANT[o.pushState]} dot>
                      {t(`orders.pushStates.${o.pushState}`)}
                    </Badge>
                    {o.lastPushError && o.pushState !== 'sent' && (
                      <div dir="ltr" className="mt-1 max-w-48 truncate text-end text-xs text-muted-foreground" title={o.lastPushError}>
                        {o.lastPushError}
                      </div>
                    )}
                  </TableCell>
                  <TableCell>{o.sourceOrderNumber ?? '—'}</TableCell>
                  <TableCell className="text-end">
                    {o.pushState === 'failed' && (
                      <Button size="sm" variant="outline" disabled={retry.isPending} onClick={() => retry.mutate(o.id)}>
                        <RotateCcw className="size-4" />
                        {t('orders.retry')}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </Page>
  );
}
