import { useTranslation } from 'react-i18next';
import type { CollectNowDto } from '@erp-platform/contracts';
import { toast } from '@erp-platform/ui';

import {
  useCancelSalesInvoice,
  useDeleteSalesInvoice,
  usePostSalesInvoice,
} from '../../api/sales-invoices/queries';
import { ApiError } from '../../../../lib/api-client';
import { confirmDialog } from '../../../../components/feedback/confirm-dialog';

/**
 * Post / cancel / delete with confirmation + toasts — shared by the invoices list and
 * the invoice details page so both behave identically. Each returns true on success.
 */
export function useSalesInvoiceActions() {
  const { t } = useTranslation();
  const postInvoice = usePostSalesInvoice();
  const cancelInvoice = useCancelSalesInvoice();
  const deleteInvoice = useDeleteSalesInvoice();

  async function run(
    action: () => Promise<unknown>,
    confirmKey: string | null,
    successKey: string,
    errorKey: string,
  ): Promise<boolean> {
    if (confirmKey && !(await confirmDialog(t(confirmKey)))) return false;
    try {
      await action();
      toast.success(t(successKey));
      return true;
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t(errorKey));
      return false;
    }
  }

  return {
    isPending: postInvoice.isPending || cancelInvoice.isPending || deleteInvoice.isPending,
    post: (
      id: string,
      { confirm = true, collect, creditOverrideReason }: { confirm?: boolean; collect?: CollectNowDto; creditOverrideReason?: string } = {},
    ) =>
      run(
        () => postInvoice.mutateAsync(collect || creditOverrideReason ? { id, body: { collect, creditOverrideReason } } : id),
        confirm ? 'sales.salesInvoices.postConfirm' : null,
        collect ? 'collectNow.success' : 'sales.salesInvoices.postSuccess',
        'sales.salesInvoices.postError',
      ),
    cancel: (id: string) =>
      run(
        () => cancelInvoice.mutateAsync(id),
        'sales.salesInvoices.cancelConfirm',
        'sales.salesInvoices.cancelSuccess',
        'sales.salesInvoices.cancelError',
      ),
    remove: (id: string) =>
      run(
        () => deleteInvoice.mutateAsync(id),
        'sales.salesInvoices.deleteConfirm',
        'sales.salesInvoices.deleteSuccess',
        'common.error',
      ),
  };
}
