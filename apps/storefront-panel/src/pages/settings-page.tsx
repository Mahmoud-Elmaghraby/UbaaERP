import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { sfConnectorSettingsSchema, type SfConnectorSettings, type SfConnectorStatus } from '@erp-platform/contracts';
import { Button, Card, CardContent, Input, Label, Skeleton } from '@erp-platform/ui';
import { api, errorText } from '../lib/api';
import { Page } from './page';

function TestResult({ status }: { status: SfConnectorStatus }) {
  const { t } = useTranslation();
  if (!status.test) return null;
  return status.test.ok ? (
    <p className="text-sm text-success">{t('settings.testOk', { tenant: status.test.tenantName, key: status.test.keyName })}</p>
  ) : (
    <p className="text-sm text-danger">
      {t('settings.testFailed', {
        error: t(`errors.${status.test.error}`, { defaultValue: status.test.error ?? '', scopes: (status.test.missingScopes ?? []).join('، ') }),
      })}
    </p>
  );
}

export function SettingsPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const status = useQuery({ queryKey: ['connector'], queryFn: () => api.get<SfConnectorStatus>('/panel/v1/connector') });
  const [form, setForm] = useState<SfConnectorSettings>({ baseUrl: '', apiKey: '', webhookSecret: '' });
  const [result, setResult] = useState<SfConnectorStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const onDone = (s: SfConnectorStatus) => {
    setResult(s);
    queryClient.setQueryData(['connector'], { ...s, test: null });
  };
  const save = useMutation({ mutationFn: (body: SfConnectorSettings) => api.put<SfConnectorStatus>('/panel/v1/connector', body), onSuccess: onDone, onError: (e) => setError(errorText(e)) });
  const test = useMutation({ mutationFn: () => api.post<SfConnectorStatus>('/panel/v1/connector/test'), onSuccess: onDone, onError: (e) => setError(errorText(e)) });
  const current = status.data;
  const baseUrl = form.baseUrl || current?.baseUrl || '';
  const valid = sfConnectorSettingsSchema.safeParse({ ...form, baseUrl }).success;

  return (
    <Page title={t('settings.title')} hint={t('settings.hint')}>
      <Card>
        <CardContent className="space-y-4 p-5">
          {status.isLoading ? (
            <Skeleton className="h-6" />
          ) : current?.connected ? (
            <p className="text-sm">{t('settings.connected', { url: current.baseUrl, prefix: current.keyPrefix })}</p>
          ) : (
            <p className="text-sm text-muted-foreground">{t('settings.notConnected')}</p>
          )}
          <form
            className="grid max-w-xl gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              setError(null);
              save.mutate({ ...form, baseUrl });
            }}
          >
            <div className="space-y-1">
              <Label htmlFor="baseUrl">{t('settings.baseUrl')}</Label>
              <Input id="baseUrl" dir="ltr" value={baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} placeholder="https://" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="apiKey">{t('settings.apiKey')}</Label>
              <Input id="apiKey" dir="ltr" value={form.apiKey} onChange={(e) => setForm({ ...form, apiKey: e.target.value })} placeholder="ubk_…" autoComplete="off" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="webhookSecret">{t('settings.webhookSecret')}</Label>
              <Input id="webhookSecret" dir="ltr" type="password" value={form.webhookSecret} onChange={(e) => setForm({ ...form, webhookSecret: e.target.value })} autoComplete="off" />
            </div>
            {current?.connected && <p className="text-xs text-muted-foreground">{t('settings.replaceHint')}</p>}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={!valid || save.isPending}>
                {t('settings.save')}
              </Button>
              {current?.connected && (
                <Button type="button" variant="outline" disabled={test.isPending} onClick={() => test.mutate()}>
                  {t('settings.test')}
                </Button>
              )}
            </div>
          </form>
          {result && <TestResult status={result} />}
          {error && <p className="text-sm text-danger">{error}</p>}
        </CardContent>
      </Card>
    </Page>
  );
}
