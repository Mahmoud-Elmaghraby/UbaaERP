import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy, KeyRound, RotateCcw, Webhook } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  integrationScopeSchema,
  type IntegrationCreateKeyInput,
  type IntegrationKeyCreatedDto,
  type IntegrationKeyDto,
  type IntegrationSaveWebhookInput,
  type IntegrationScope,
  type IntegrationWebhookCreatedDto,
  type IntegrationWebhookDeliveryDto,
  type IntegrationWebhookSubscriptionDto,
} from '@erp-platform/contracts';
import {
  Badge,
  Button,
  Can,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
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
  toast,
} from '@erp-platform/ui';

import { apiDelete, apiGet, apiPost, apiPut, ApiError } from '../../lib/api-client';
import { formatDateTime } from '../../lib/format-date';
import { confirmDialog } from '../../components/feedback/confirm-dialog';

const PERMISSION = 'settings.integrations.manage';
const KEY = ['integrations'] as const;
const SCOPES = integrationScopeSchema.options;
const DELIVERY_VARIANT: Record<IntegrationWebhookDeliveryDto['status'], 'neutral' | 'success' | 'danger'> = {
  pending: 'neutral',
  delivered: 'success',
  failed: 'danger',
};

/** i18next reads ':' as a namespace separator, so scope keys use '_' in ar.json. */
const scopeKey = (scope: string) => `settings.integrations.keys.scopeNames.${scope.replace(':', '_')}`;

function useErrorToast() {
  const { t } = useTranslation();
  return (err: unknown) => toast.error(err instanceof ApiError ? err.message : t('common.error'));
}

/** A secret shown once: the value, a copy button and why it will not be shown again. */
function ShownOnce({ label, value }: { label: string; value: string }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2 rounded-md border border-warning/40 bg-warning/10 p-3">
      <p className="text-sm">{label}</p>
      <div className="flex items-center gap-2">
        <code dir="ltr" className="flex-1 break-all rounded bg-background px-2 py-1 text-xs">
          {value}
        </code>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void navigator.clipboard.writeText(value).then(() => toast.success(t('settings.integrations.copied')))}
        >
          <Copy className="size-4" />
          {t('settings.integrations.copy')}
        </Button>
      </div>
    </div>
  );
}

function KeysCard() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const onError = useErrorToast();
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<IntegrationScope[]>([...SCOPES]);
  const [created, setCreated] = useState<string | null>(null);
  const keys = useQuery({ queryKey: [...KEY, 'keys'], queryFn: () => apiGet<IntegrationKeyDto[]>('/integrations/keys') });
  const create = useMutation({
    mutationFn: (input: IntegrationCreateKeyInput) => apiPost<IntegrationKeyCreatedDto>('/integrations/keys', input),
    onSuccess: (key) => {
      setCreated(key.key);
      setName('');
      void queryClient.invalidateQueries({ queryKey: [...KEY, 'keys'] });
    },
    onError,
  });
  const revoke = useMutation({
    mutationFn: (id: string) => apiPost<IntegrationKeyDto>(`/integrations/keys/${id}/revoke`),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: [...KEY, 'keys'] }),
    onError,
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <KeyRound className="size-4" />
          {t('settings.integrations.keys.title')}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            create.mutate({ name: name.trim(), scopes });
          }}
        >
          <div className="space-y-1">
            <Label htmlFor="integration-key-name">{t('settings.integrations.keys.name')}</Label>
            <Input
              id="integration-key-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={t('settings.integrations.keys.namePlaceholder')}
              maxLength={100}
            />
          </div>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t('settings.integrations.keys.scopes')}</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {SCOPES.map((scope) => (
                <label key={scope} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={scopes.includes(scope)}
                    onCheckedChange={(checked) =>
                      setScopes((current) => (checked ? [...current, scope] : current.filter((s) => s !== scope)))
                    }
                  />
                  {t(scopeKey(scope))}
                </label>
              ))}
            </div>
          </fieldset>
          <Button type="submit" disabled={name.trim().length < 2 || scopes.length === 0 || create.isPending}>
            {t('settings.integrations.keys.create')}
          </Button>
        </form>
        {created && <ShownOnce label={t('settings.integrations.keys.created')} value={created} />}
        {keys.isLoading ? (
          <Skeleton className="h-20" />
        ) : (keys.data ?? []).length === 0 ? (
          <EmptyState className="py-6" title={t('settings.integrations.keys.empty')} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('settings.integrations.keys.name')}</TableHead>
                <TableHead>{t('settings.integrations.keys.prefix')}</TableHead>
                <TableHead>{t('settings.integrations.keys.scopes')}</TableHead>
                <TableHead>{t('settings.integrations.keys.lastUsed')}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {(keys.data ?? []).map((key) => (
                <TableRow key={key.id}>
                  <TableCell>{key.name}</TableCell>
                  <TableCell>
                    <code dir="ltr" className="text-xs">
                      {key.keyPrefix}…
                    </code>
                  </TableCell>
                  <TableCell className="text-xs">{key.scopes.map((s) => t(scopeKey(s))).join('، ')}</TableCell>
                  <TableCell className="text-xs">{key.lastUsedAt ? formatDateTime(key.lastUsedAt) : t('settings.integrations.keys.never')}</TableCell>
                  <TableCell className="text-end">
                    {key.revokedAt ? (
                      <Badge variant="neutral">{t('settings.integrations.keys.revoked')}</Badge>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={revoke.isPending}
                        onClick={async () => {
                          if (await confirmDialog(t('settings.integrations.keys.revokeConfirm'))) revoke.mutate(key.id);
                        }}
                      >
                        {t('settings.integrations.keys.revoke')}
                      </Button>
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

function WebhookCard() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const onError = useErrorToast();
  const subscriptions = useQuery({
    queryKey: [...KEY, 'webhooks'],
    queryFn: () => apiGet<IntegrationWebhookSubscriptionDto[]>('/integrations/webhooks'),
  });
  const current = subscriptions.data?.[0] ?? null;
  const [url, setUrl] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const onSaved = (saved: IntegrationWebhookCreatedDto) => {
    if (saved.secret) setSecret(saved.secret);
    setUrl(null);
    void queryClient.invalidateQueries({ queryKey: [...KEY, 'webhooks'] });
  };
  const save = useMutation({
    mutationFn: (input: IntegrationSaveWebhookInput & { regenerate?: boolean }) => {
      const { regenerate, ...body } = input;
      if (!current) return apiPost<IntegrationWebhookCreatedDto>('/integrations/webhooks', body);
      // A new secret is generated in the browser (the server only ever stores it encrypted).
      const fresh = regenerate ? randomSecret() : undefined;
      return apiPut<IntegrationWebhookCreatedDto>(`/integrations/webhooks/${current.id}`, { ...body, secret: fresh });
    },
    onSuccess: onSaved,
    onError,
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiDelete<void>(`/integrations/webhooks/${id}`),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: [...KEY, 'webhooks'] }),
    onError,
  });
  const shownUrl = url ?? current?.url ?? '';

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Webhook className="size-4" />
          {t('settings.integrations.webhooks.title')}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {subscriptions.isLoading ? (
          <Skeleton className="h-10" />
        ) : (
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              save.mutate({ url: shownUrl.trim(), eventTypes: [], isActive: current?.isActive ?? true });
            }}
          >
            <div className="space-y-1">
              <Label htmlFor="integration-webhook-url">{t('settings.integrations.webhooks.url')}</Label>
              <Input
                id="integration-webhook-url"
                dir="ltr"
                type="url"
                value={shownUrl}
                onChange={(event) => setUrl(event.target.value)}
                placeholder="https://"
              />
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" disabled={!/^https?:\/\/.+/i.test(shownUrl.trim()) || save.isPending}>
                {t('settings.integrations.webhooks.save')}
              </Button>
              {current && (
                <>
                  <label className="flex items-center gap-2 text-sm">
                    <Switch
                      checked={current.isActive}
                      onCheckedChange={(isActive) => save.mutate({ url: current.url, eventTypes: current.eventTypes, isActive })}
                    />
                    {t('settings.integrations.webhooks.active')}
                  </label>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={save.isPending}
                    onClick={async () => {
                      if (await confirmDialog(t('settings.integrations.webhooks.newSecretConfirm'))) {
                        save.mutate({ url: current.url, eventTypes: current.eventTypes, isActive: current.isActive, regenerate: true });
                      }
                    }}
                  >
                    {t('settings.integrations.webhooks.newSecret')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={remove.isPending}
                    onClick={async () => {
                      if (await confirmDialog(t('settings.integrations.webhooks.removeConfirm'))) remove.mutate(current.id);
                    }}
                  >
                    {t('settings.integrations.webhooks.remove')}
                  </Button>
                </>
              )}
            </div>
          </form>
        )}
        {!current && !subscriptions.isLoading && <p className="text-sm text-muted-foreground">{t('settings.integrations.webhooks.empty')}</p>}
        {secret && <ShownOnce label={t('settings.integrations.webhooks.created')} value={secret} />}
      </CardContent>
    </Card>
  );
}

function DeliveriesCard() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const onError = useErrorToast();
  const deliveries = useQuery({
    queryKey: [...KEY, 'deliveries'],
    queryFn: () => apiGet<IntegrationWebhookDeliveryDto[]>('/integrations/webhooks/deliveries'),
    refetchInterval: 15_000,
  });
  const retry = useMutation({
    mutationFn: (id: string) => apiPost<IntegrationWebhookDeliveryDto>(`/integrations/webhooks/deliveries/${id}/retry`),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: [...KEY, 'deliveries'] }),
    onError,
  });
  const rows = deliveries.data ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t('settings.integrations.deliveries.title')}</CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        {deliveries.isLoading ? (
          <Skeleton className="m-4 h-20" />
        ) : rows.length === 0 ? (
          <EmptyState className="py-8" title={t('settings.integrations.deliveries.empty')} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('settings.integrations.deliveries.when')}</TableHead>
                <TableHead>{t('settings.integrations.deliveries.event')}</TableHead>
                <TableHead>{t('settings.integrations.deliveries.order')}</TableHead>
                <TableHead>{t('settings.integrations.deliveries.status')}</TableHead>
                <TableHead>{t('settings.integrations.deliveries.attempts')}</TableHead>
                <TableHead>{t('settings.integrations.deliveries.lastError')}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="text-xs">{formatDateTime(row.createdAt)}</TableCell>
                  <TableCell>{t(`settings.integrations.deliveries.events.${row.eventType.replace(/\./g, '__')}`, { defaultValue: row.eventType })}</TableCell>
                  <TableCell>{row.orderNumber ?? '—'}</TableCell>
                  <TableCell>
                    <Badge variant={DELIVERY_VARIANT[row.status]} dot>
                      {t(`settings.integrations.deliveries.statuses.${row.status}`)}
                    </Badge>
                  </TableCell>
                  <TableCell>{row.attempts}</TableCell>
                  <TableCell dir="ltr" className="max-w-56 truncate text-xs text-muted-foreground" title={row.lastError ?? ''}>
                    {row.lastError ?? ''}
                  </TableCell>
                  <TableCell className="text-end">
                    {row.status !== 'delivered' && (
                      <Button size="sm" variant="outline" disabled={retry.isPending} onClick={() => retry.mutate(row.id)}>
                        <RotateCcw className="size-4" />
                        {t('settings.integrations.deliveries.retry')}
                      </Button>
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

function randomSecret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * التكاملات (storefront plan §4.6): the keys the ordering app uses, the URL order status changes are posted to, and
 * the latest of those posts. Shown only when the 'storefront' module is on (settings hub) and to holders of
 * settings.integrations.manage — which the API enforces on every route as well.
 */
export function IntegrationsTab() {
  const { t } = useTranslation();
  return (
    <Can permission={PERMISSION}>
      <div className="min-w-0 space-y-4">
        <p className="text-sm text-muted-foreground">{t('settings.integrations.description')}</p>
        <KeysCard />
        <WebhookCard />
        <DeliveriesCard />
      </div>
    </Can>
  );
}
