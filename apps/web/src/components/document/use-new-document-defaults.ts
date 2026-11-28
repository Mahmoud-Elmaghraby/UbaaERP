import { useEffect, useRef } from 'react';
import type { FieldValues, Path, PathValue, UseFormReturn } from 'react-hook-form';
import type { CustomerDto } from '@erp-platform/contracts';

import { useQuery } from '@tanstack/react-query';

import { apiGet } from '../../lib/api-client';
import { useAppSetting } from '../../lib/app-settings';

/**
 * Fills a NEW document from the settings hub, once, when the settings (and, for sales, the
 * walk-in customer — fetched alone, not the whole customer list, gap #59) have loaded: the default notes / terms when the notes are still empty, and on sales
 * documents the walk-in customer ('sales.prefillWalkInCustomer') when no customer was chosen. An
 * existing document is never touched. Shared by sales and purchases editors.
 */
export function useNewDocumentDefaults<T extends FieldValues & { notes?: string | null }>(
  form: UseFormReturn<T>,
  {
    isNew,
    notesSetting,
    prefillCustomer = true,
  }: {
    isNew: boolean;
    notesSetting: 'sales.defaultInvoiceNotes' | 'sales.defaultQuotationTerms' | 'purchases.defaultOrderNotes';
    /** Sales only: put the walk-in customer on a new document. */
    prefillCustomer?: boolean;
  },
) {
  const { get, loaded } = useAppSetting();
  const done = useRef(false);
  const walkInQuery = useQuery({
    queryKey: ['customers', 'walk-in'],
    queryFn: () => apiGet<CustomerDto | null>('/customers/walk-in'),
    enabled: isNew && prefillCustomer,
  });
  const walkIn = walkInQuery.data ?? null;
  const walkInPending = prefillCustomer && walkInQuery.isPending;
  useEffect(() => {
    if (!isNew || done.current || !loaded || walkInPending) return;
    done.current = true;
    const notes = get(notesSetting);
    if (notes && !form.getValues('notes' as Path<T>)) form.setValue('notes' as Path<T>, notes as PathValue<T, Path<T>>);
    if (prefillCustomer && get('sales.prefillWalkInCustomer') && !form.getValues('customerId' as Path<T>)) {
      if (walkIn && walkIn.isActive !== false) form.setValue('customerId' as Path<T>, walkIn.id as PathValue<T, Path<T>>, { shouldValidate: true });
    }
  }, [isNew, loaded, walkInPending, walkIn, get, form, notesSetting, prefillCustomer]);
}
