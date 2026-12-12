import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshCw } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SfItemOverrideInput, SfPanelItemDto, SfSyncRunDto } from '@erp-platform/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Input,
  Label,
  Skeleton,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
  toast,
} from '@erp-platform/ui';
import { api, errorText } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { Page } from './page';

function SyncRuns() {
  const { t } = useTranslation();
  const runs = useQuery({ queryKey: ['sync-runs'], queryFn: () => api.get<SfSyncRunDto[]>('/panel/v1/catalog/sync-runs'), refetchInterval: 30_000 });
  const rows = (runs.data ?? []).slice(0, 6);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t('catalog.runs')}</CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        {rows.length === 0 ? (
          <EmptyState className="py-6" title={runs.isError ? errorText(runs.error) : t('common.empty')} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('catalog.started')}</TableHead>
                <TableHead>{t('catalog.kind')}</TableHead>
                <TableHead>{t('catalog.result')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="text-xs">{formatDateTime(r.startedAt)}</TableCell>
                  <TableCell>{t(`catalog.kinds.${r.kind}`)}</TableCell>
                  <TableCell>
                    {r.error ? (
                      <span dir="ltr" className="text-xs text-danger">
                        {r.error}
                      </span>
                    ) : r.finishedAt ? (
                      <Badge variant="success" dot>
                        {t('catalog.ok')}
                        {r.counts ? ` · ${Object.values(r.counts).reduce((a, b) => a + b, 0)}` : ''}
                      </Badge>
                    ) : (
                      <Badge variant="info">{t('catalog.running')}</Badge>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function EditDialog({ item, onClose, onSave }: { item: SfPanelItemDto | null; onClose: () => void; onSave: (id: string, body: SfItemOverrideInput) => void }) {
  const { t } = useTranslation();
  const [imageUrl, setImageUrl] = useState('');
  const [description, setDescription] = useState('');
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  if (item && loadedFor !== item.id) {
    setLoadedFor(item.id);
    setImageUrl(item.imageUrl ?? '');
    setDescription(item.description ?? '');
  }
  return (
    <Dialog open={item !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{item?.name}</DialogTitle>
        </DialogHeader>
        {item && (
          <div className="grid gap-3">
            <div className="space-y-1">
              <Label htmlFor="ov-image">{t('catalog.imageUrl')}</Label>
              <Input id="ov-image" dir="ltr" value={imageUrl} onChange={(e) => setImageUrl(e.target.value)} placeholder="https://" />
              {item.sourceImageUrl && <p className="truncate text-xs text-muted-foreground">{t('catalog.sourceValue', { value: item.sourceImageUrl })}</p>}
            </div>
            <div className="space-y-1">
              <Label htmlFor="ov-desc">{t('catalog.description')}</Label>
              <Textarea id="ov-desc" rows={4} value={description} onChange={(e) => setDescription(e.target.value)} />
              {item.sourceDescription && <p className="text-xs text-muted-foreground">{t('catalog.sourceValue', { value: item.sourceDescription })}</p>}
            </div>
          </div>
        )}
        <DialogFooter>
          <Button
            onClick={() => item && onSave(item.id, { imageUrl: imageUrl.trim() || null, description: description.trim() || null })}
            disabled={imageUrl.trim() !== '' && !/^https?:\/\/.+/i.test(imageUrl.trim())}
          >
            {t('common.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function CatalogPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<SfPanelItemDto | null>(null);
  const items = useQuery({ queryKey: ['items', q.trim()], queryFn: () => api.get<SfPanelItemDto[]>(`/panel/v1/catalog/items?q=${encodeURIComponent(q.trim())}`) });
  const sync = useMutation({
    mutationFn: () => api.post('/panel/v1/catalog/sync'),
    onSuccess: () => {
      toast.success(t('catalog.synced'));
      void queryClient.invalidateQueries({ queryKey: ['items'] });
      void queryClient.invalidateQueries({ queryKey: ['sync-runs'] });
    },
    onError: (err) => {
      toast.error(errorText(err));
      void queryClient.invalidateQueries({ queryKey: ['sync-runs'] });
    },
  });
  const override = useMutation({
    mutationFn: ({ id, body }: { id: string; body: SfItemOverrideInput }) => api.put(`/panel/v1/catalog/items/${id}/override`, body),
    onSuccess: () => {
      setEditing(null);
      void queryClient.invalidateQueries({ queryKey: ['items'] });
    },
    onError: (err) => toast.error(errorText(err)),
  });
  const rows = items.data ?? [];

  return (
    <Page
      title={t('catalog.title')}
      hint={t('catalog.hint')}
      actions={
        <Button onClick={() => sync.mutate()} disabled={sync.isPending}>
          <RefreshCw className={`size-4 ${sync.isPending ? 'animate-spin' : ''}`} />
          {t('catalog.syncNow')}
        </Button>
      }
    >
      <SyncRuns />
      <Input className="max-w-sm" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('common.search')} />
      <Card className="overflow-hidden">
        {items.isLoading ? (
          <Skeleton className="m-4 h-24" />
        ) : rows.length === 0 ? (
          <EmptyState className="py-10" title={items.isError ? errorText(items.error) : t('common.empty')} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('catalog.item')}</TableHead>
                <TableHead>{t('catalog.category')}</TableHead>
                <TableHead>{t('catalog.hidden')}</TableHead>
                <TableHead>{t('catalog.featured')}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((item) => (
                <TableRow key={item.id} className={item.hidden || !item.active ? 'opacity-60' : undefined}>
                  <TableCell>
                    <div className="flex items-center gap-3">
                      {(item.imageUrl ?? item.sourceImageUrl) && <img src={(item.imageUrl ?? item.sourceImageUrl)!} alt="" className="size-10 rounded object-cover" />}
                      <div>
                        <div className="font-medium">{item.name}</div>
                        {!item.active && <div className="text-xs text-muted-foreground">{t('catalog.inactive')}</div>}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>{item.categoryName ?? '—'}</TableCell>
                  <TableCell>
                    <Switch checked={item.hidden} aria-label={t('catalog.hidden')} onCheckedChange={(hidden) => override.mutate({ id: item.id, body: { hidden } })} />
                  </TableCell>
                  <TableCell>
                    <Switch checked={item.featured} aria-label={t('catalog.featured')} onCheckedChange={(featured) => override.mutate({ id: item.id, body: { featured } })} />
                  </TableCell>
                  <TableCell className="text-end">
                    <Button size="sm" variant="outline" onClick={() => setEditing(item)}>
                      {t('catalog.edit')}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
      <EditDialog item={editing} onClose={() => setEditing(null)} onSave={(id, body) => override.mutate({ id, body })} />
    </Page>
  );
}
