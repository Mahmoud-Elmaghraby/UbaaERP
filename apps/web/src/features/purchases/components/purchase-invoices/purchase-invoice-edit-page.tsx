import { Link, Navigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button, EmptyState, Skeleton } from '@erp-platform/ui';
import { FileQuestion } from 'lucide-react';

import { usePurchaseInvoice } from '../../api/purchase-invoices/queries';
import { PurchaseInvoiceCreatePage } from './purchase-invoice-create-page';
import { PURCHASE_INVOICES_PATH } from './purchase-invoices-tab';

/**
 * Edit a draft purchase invoice (gap #73): the create page, opened on the saved draft. Mounted only once the draft
 * has loaded, because the page seeds its lines, discounts and taxes from it once. A posted / cancelled invoice is
 * not editable — its page is shown instead.
 */
export function PurchaseInvoiceEditPage() {
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const { data: invoice, isLoading, isError } = usePurchaseInvoice(id);

  if (isLoading) {
    return (
      <div className="flex flex-col gap-5">
        <Skeleton className="h-14 w-full rounded-xl" />
        <Skeleton className="h-72 w-full rounded-xl" />
      </div>
    );
  }
  if (isError || !invoice) {
    return (
      <EmptyState
        icon={<FileQuestion />}
        title={t('documents.notFound')}
        action={
          <Button variant="outline" asChild>
            <Link to={PURCHASE_INVOICES_PATH}>{t('documents.back')}</Link>
          </Button>
        }
      />
    );
  }
  if (invoice.status !== 'draft') return <Navigate to={`${PURCHASE_INVOICES_PATH}/${invoice.id}`} replace />;
  return <PurchaseInvoiceCreatePage key={invoice.id} editing={invoice} />;
}
