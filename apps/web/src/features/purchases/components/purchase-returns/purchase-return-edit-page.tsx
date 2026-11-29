import { Link, Navigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button, EmptyState, Skeleton } from '@erp-platform/ui';
import { FileQuestion } from 'lucide-react';

import { usePurchaseReturn } from '../../api/purchase-returns/queries';
import { PurchaseReturnCreatePage } from './purchase-return-create-page';
import { PURCHASE_RETURNS_PATH } from './purchase-return-status';

/**
 * Edit a draft purchase return (gap #72): the new-return page, opened on the saved draft once it has loaded (the
 * page seeds its lines from it once). A confirmed / cancelled return is not editable — its page is shown instead.
 */
export function PurchaseReturnEditPage() {
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const { data: saved, isLoading, isError } = usePurchaseReturn(id);

  if (isLoading) return <Skeleton className="h-96 w-full rounded-xl" />;
  if (isError || !saved) {
    return (
      <EmptyState
        icon={<FileQuestion />}
        title={t('documents.notFound')}
        action={
          <Button variant="outline" asChild>
            <Link to={PURCHASE_RETURNS_PATH}>{t('documents.back')}</Link>
          </Button>
        }
      />
    );
  }
  if (saved.status !== 'draft') return <Navigate to={`${PURCHASE_RETURNS_PATH}/${saved.id}`} replace />;
  return <PurchaseReturnCreatePage key={saved.id} editing={saved} />;
}
