import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { MoneyDto, SalesOrderInvoiceableDto } from '@erp-platform/contracts';

import { apiGet } from '../../../../lib/api-client';
import { useSalesOrder } from '../../api/sales-orders/queries';

export interface InvoiceableSoLine {
  salesOrderLineId: string;
  productVariantId: string;
  /** Unit of the source line (quantities here are in it); null = base unit. */
  unitOfMeasureId: string | null;
  ordered: number;
  delivered: number;
  invoiced: number;
  remaining: number;
  unitPrice: MoneyDto;
}

/**
 * What each sales order line can still be invoiced, from GET /sales-invoices/invoiceable/:id:
 * under the tenant's invoice policy (gap #84) that is ordered − invoiced, or delivered − invoiced.
 * The backend re-validates the same rule on submit.
 */
export function useSalesOrderInvoiceable(salesOrderId: string | null | undefined) {
  const { data: order, isLoading: orderLoading } = useSalesOrder(salesOrderId);
  const { data: invoiceable, isLoading: invoiceableLoading } = useQuery({
    queryKey: ['sales-invoices', 'invoiceable', salesOrderId],
    queryFn: () => apiGet<SalesOrderInvoiceableDto>(`/sales-invoices/invoiceable/${salesOrderId}`),
    enabled: Boolean(salesOrderId),
  });

  const lines = useMemo<InvoiceableSoLine[]>(() => {
    const byLine = new Map((invoiceable?.lines ?? []).map((line) => [line.salesOrderLineId, line]));
    return (order?.lines ?? []).map((line) => {
      const info = byLine.get(line.id);
      return {
        salesOrderLineId: line.id,
        productVariantId: line.productVariantId,
        unitOfMeasureId: line.unitOfMeasureId ?? null,
        ordered: line.quantity,
        delivered: info?.delivered ?? 0,
        invoiced: info?.invoiced ?? 0,
        remaining: info?.remaining ?? 0,
        unitPrice: line.unitPrice,
      };
    });
  }, [order, invoiceable]);

  return { lines, policy: invoiceable?.policy ?? 'ordered', isLoading: orderLoading || invoiceableLoading };
}
