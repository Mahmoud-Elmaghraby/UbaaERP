import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Can, Skeleton, cn, useHasFeature } from '@erp-platform/ui';
import { useQuery } from '@tanstack/react-query';
import type { OutboxSummaryDto } from '@erp-platform/contracts';
import { CheckCircle2, ChevronLeft } from 'lucide-react';

import { useSalesInvoiceRegisterPage } from '../../features/sales/api/sales-invoices/queries';
import { usePurchaseInvoiceRegisterPage } from '../../features/purchases/api/purchase-invoices/queries';
import { useJournalEntriesPage } from '../../features/accounting/api/journal-entries/queries';
import { useStockLevels } from '../../features/inventory/api/stock/queries';
import { useTransfersAwaitingReceipt } from '../../features/inventory/api/stock-documents/queries';
import { apiGet } from '../../lib/api-client';
import { FEATURE_KEYS } from '../../lib/feature-keys';
import { INV, PURCH, SALES } from '../../lib/permissions';

/** One row and the total: a count without downloading the list. */
const COUNT_ONLY = { limit: 1, offset: 0 };

type Tone = 'warning' | 'info' | 'danger';

function AttentionRow({
  to,
  title,
  count,
  isLoading,
  tone,
  detail,
}: {
  to: string;
  title: ReactNode;
  count: number;
  isLoading: boolean;
  tone: Tone;
  /** Replaces the «needs action» line when there is something more precise to say. */
  detail?: ReactNode;
}) {
  const { t } = useTranslation();
  const clear = !isLoading && count === 0;
  return (
    <Link
      to={to}
      className="flex items-center gap-3 rounded-lg border border-border/70 p-3 transition-colors hover:border-primary/40 hover:bg-accent/40"
    >
      {isLoading ? (
        <Skeleton className="h-9 w-9 rounded-lg" />
      ) : (
        <span
          className={cn(
            'tabular flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-sm font-bold',
            clear && 'bg-success-soft text-success',
            !clear && tone === 'warning' && 'bg-warning-soft text-warning',
            !clear && tone === 'info' && 'bg-info-soft text-info',
            !clear && tone === 'danger' && 'bg-danger-soft text-danger',
          )}
        >
          {clear ? <CheckCircle2 className="h-4 w-4" /> : count}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col leading-snug">
        <span className="truncate text-sm font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">
          {clear ? t('home.attention.allClear') : (detail ?? t('home.attention.needsAction'))}
        </span>
      </span>
      <ChevronLeft className="h-4 w-4 shrink-0 text-muted-foreground" />
    </Link>
  );
}

function DraftSalesInvoices() {
  const { t } = useTranslation();
  // A one-row page: the server counts (gap #60), nothing is downloaded.
  const { data, isLoading } = useSalesInvoiceRegisterPage({ status: 'draft' }, COUNT_ONLY);
  const count = data?.total ?? 0;
  return (
    <AttentionRow
      to="/sales/sales-invoices"
      title={t('home.attention.draftSalesInvoices')}
      count={count}
      isLoading={isLoading}
      tone="info"
    />
  );
}

function DraftPurchaseInvoices() {
  const { t } = useTranslation();
  const { data, isLoading } = usePurchaseInvoiceRegisterPage({ status: 'draft' }, COUNT_ONLY);
  const count = data?.total ?? 0;
  return (
    <AttentionRow
      to="/purchases/purchase-invoices"
      title={t('home.attention.draftPurchaseInvoices')}
      count={count}
      isLoading={isLoading}
      tone="info"
    />
  );
}

function DraftJournalEntries() {
  const { t } = useTranslation();
  const { data, isLoading } = useJournalEntriesPage({ status: 'draft' }, COUNT_ONLY);
  return (
    <AttentionRow
      to="/accounting/journal-entries"
      title={t('home.attention.draftJournalEntries')}
      count={data?.total ?? 0}
      isLoading={isLoading}
      tone="warning"
    />
  );
}

function LowStock() {
  const { t } = useTranslation();
  // Only the low levels come back (filtered on the server).
  const { data, isLoading } = useStockLevels({ belowReorderPoint: true });
  const count = (data ?? []).length;
  return (
    <AttentionRow
      to="/inventory/stock"
      title={t('home.attention.lowStock')}
      count={count}
      isLoading={isLoading}
      tone="danger"
    />
  );
}

/**
 * W7: transfers dispatched into the user's warehouses (vans aside) that nobody received yet — red when some are late
 * per the inventory setting. Opens the in-transit tab, late ones only when there are any.
 */
function TransfersToReceive() {
  const { t } = useTranslation();
  const { data, isLoading } = useTransfersAwaitingReceipt();
  const late = data?.late ?? 0;
  return (
    <AttentionRow
      to={`/inventory/transfers?status=in_transit${late > 0 ? '&late=1' : ''}`}
      title={t('home.attention.transfersToReceive')}
      count={data?.waiting ?? 0}
      isLoading={isLoading}
      tone={late > 0 ? 'danger' : 'warning'}
      detail={
        late > 0 ? (
          <span className="text-danger">{t('home.attention.transfersLate', { count: late, days: data?.lateAfterDays })}</span>
        ) : undefined
      }
    />
  );
}

/**
 * Background work (stock movement, journal entry) a confirmed document left behind that failed after every retry
 * (W5). Shown only when there is some: unlike drafts it is not routine, and "all clear" here would just be noise.
 */
function FailedBackgroundOperations() {
  const { t } = useTranslation();
  // Same key as the settings tab, so both share one cache entry.
  const { data } = useQuery({
    queryKey: ['outbox-events', 'summary'],
    queryFn: () => apiGet<OutboxSummaryDto>('/outbox-events/summary'),
    refetchInterval: 60_000,
  });
  const count = data?.failed ?? 0;
  if (count === 0) return null;
  return (
    <AttentionRow
      to="/settings/operations"
      title={t('home.attention.failedOperations')}
      count={count}
      isLoading={false}
      tone="danger"
    />
  );
}

/**
 * "Needs your attention" — real counts from existing list endpoints (no invented
 * numbers). Each row only mounts (and so only fetches) when the user has the module's
 * permission, and Accounting only when the tenant has that feature.
 */
export function HomeAttention() {
  const { t } = useTranslation();
  const accountingEnabled = useHasFeature(FEATURE_KEYS.ACCOUNTING);
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-base font-semibold">{t('home.attention.title')}</h2>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Can permission={SALES.view}>
          <DraftSalesInvoices />
        </Can>
        <Can permission={PURCH.view}>
          <DraftPurchaseInvoices />
        </Can>
        {accountingEnabled ? (
          <Can permission="accounting.manage">
            <DraftJournalEntries />
          </Can>
        ) : null}
        <Can permission={INV.reportsView}>
          <LowStock />
        </Can>
        <Can permission={INV.transfersApprove}>
          <TransfersToReceive />
        </Can>
        <Can permission="settings.manage">
          <FailedBackgroundOperations />
        </Can>
      </div>
    </section>
  );
}
