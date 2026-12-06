import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Loader2 } from 'lucide-react';
import type { DocumentBackgroundStatusDto } from '@erp-platform/contracts';
import { Can } from '@erp-platform/ui';

import { apiGet } from '../../lib/api-client';

/** Where the admin retries a failed operation (settings hub → background operations). */
const OPERATIONS_PATH = '/settings/operations';

/** The error's code is kept at the end of the stored reason ("… [STOCK_MOVEMENT.INSUFFICIENT_STOCK]"): not for people. */
const withoutCode = (reason: string) => reason.replace(/\s*\[[A-Z0-9_.]+\]\s*$/, '');

/**
 * W5 (docs/handover/10-simulation-report.md): a confirmed document still moves its stock / posts its journal entry in
 * the background. When that failed after every retry, say so on the document itself, with the reason — before, only
 * the settings screen showed it and the document just read «confirmed». While it is still waiting, a quiet line.
 */
export function BackgroundStatusAlert({ entityId }: { entityId: string }) {
  const { t } = useTranslation();
  const { data } = useQuery({
    queryKey: ['background-status', entityId],
    queryFn: () => apiGet<DocumentBackgroundStatusDto>(`/background-status/${entityId}`),
    // Fast while something is running (it normally ends within seconds), then an occasional look.
    refetchInterval: (query) => ((query.state.data?.waiting ?? 0) > 0 ? 4_000 : 60_000),
  });
  if (!data) return null;

  if (data.failed > 0) {
    return (
      <div role="alert" className="mb-5 flex items-start gap-2 rounded-lg bg-danger-soft px-3 py-2.5 text-sm text-danger">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <div className="grid gap-1">
          <span className="font-semibold">{t('documents.background.failedTitle')}</span>
          {data.failures.map((failure, index) => (
            <span key={`${failure.eventType}-${index}`}>
              <span className="font-medium">
                {t(`settings.operations.types.${failure.eventType.replace(/\./g, '_')}`, { defaultValue: failure.eventType })}
              </span>
              {failure.reason ? `: ${withoutCode(failure.reason)}` : null}
            </span>
          ))}
          <Can
            permission="settings.manage"
            fallback={<span className="text-xs">{t('documents.background.failedHint')}</span>}
          >
            <span className="text-xs">
              {t('documents.background.failedHintAdmin')}{' '}
              <Link to={OPERATIONS_PATH} className="font-semibold underline underline-offset-2">
                {t('documents.background.openOperations')}
              </Link>
            </span>
          </Can>
        </div>
      </div>
    );
  }

  if (data.waiting > 0) {
    return (
      <div role="status" className="mb-5 flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        {t('documents.background.waiting')}
      </div>
    );
  }
  return null;
}
