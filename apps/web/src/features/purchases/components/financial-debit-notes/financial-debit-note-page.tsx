import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Badge, Button, Can, EmptyState, Input, Skeleton, toast } from '@erp-platform/ui';
import { Ban, CheckCircle2, FileQuestion, Trash2 } from 'lucide-react';

import {
  useAllocateFinancialDebitNote,
  useDeleteFinancialDebitNote,
  useFinancialDebitNote,
  useFinancialDebitNoteAction,
  useVoidFinancialDebitNote,
  useSupplierOpenInvoices,
} from '../../api/financial-debit-notes/queries';
import { ApiError } from '../../../../lib/api-client';
import { formatDate } from '../../../../lib/format-date';
import { decimalToMinorUnits, formatMoney } from '../../../../lib/money';
import { Amount, AMOUNT_CELL } from '../../../../components/amount';
import {
  DocumentBody,
  DocumentHeaderBar,
  InfoGrid,
  SectionCard,
  TotalsPanel,
} from '../../../../components/document/document-layout';
import { VoidPaymentDialog } from '../../../../components/document/void-payment-dialog';
import { confirmDialog } from '../../../../components/feedback/confirm-dialog';
import { useBranchInfo } from '../../../../components/list/branch-column';
import { ENTITY_ROUTES } from '../../../../lib/entity-routes';
import { PURCH, PURCH_WRITE } from '../../../../lib/permissions';
import { CREDIT_NOTES_LIST_PATH, FINANCIAL_DEBIT_NOTE_STATUS_VARIANT } from './financial-debit-note-status';
import { DocumentHistory } from '../../../../components/document/document-history';

/** One financial debit note: lines, totals, what it settled, and post / allocate / void. */
export function FinancialDebitNotePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const { data: note, isLoading, isError } = useFinancialDebitNote(id);
  const branchInfo = useBranchInfo(note?.branchId);
  const action = useFinancialDebitNoteAction();
  const remove = useDeleteFinancialDebitNote();
  const allocate = useAllocateFinancialDebitNote();
  const voidNote = useVoidFinancialDebitNote();
  const [voiding, setVoiding] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const { data: invoices } = useSupplierOpenInvoices(note?.supplierId, Boolean(note?.supplierId) && note?.status === 'posted');
  const openInvoices = useMemo(
    () =>
      (invoices ?? []).filter(
        (row) => row.status === 'posted' && row.currency === note?.currency && BigInt(row.outstandingMinorUnits) > 0n,
      ),
    [invoices, note?.currency],
  );

  if (isLoading) return <Skeleton className="h-64 w-full rounded-xl" />;
  if (isError || !note) {
    return (
      <EmptyState
        icon={<FileQuestion />}
        title={t('documents.notFound')}
        action={
          <Button variant="outline" asChild>
            <Link to={CREDIT_NOTES_LIST_PATH}>{t('documents.back')}</Link>
          </Button>
        }
      />
    );
  }

  const currency = note.currency;
  const unallocated = BigInt(note.unallocatedAmount.amountMinorUnits);

  async function run(fn: () => Promise<unknown>, success: string, confirmKey?: string): Promise<boolean> {
    if (confirmKey && !(await confirmDialog(t(confirmKey)))) return false;
    try {
      await fn();
      toast.success(t(success));
      return true;
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('common.error'));
      return false;
    }
  }

  async function saveAllocation() {
    if (!note) return;
    const allocations = Object.entries(drafts)
      .map(([purchaseInvoiceId, value]) => {
        try {
          return { purchaseInvoiceId, amount: { amountMinorUnits: decimalToMinorUnits(value.trim()), currency } };
        } catch {
          return null;
        }
      })
      .filter((a): a is NonNullable<typeof a> => a !== null && BigInt(a.amount.amountMinorUnits) > 0n);
    if (allocations.length === 0) return;
    if (await run(() => allocate.mutateAsync({ id: note.id, input: { allocations } }), 'purchases.financialDebitNotes.allocatedSuccess')) {
      setDrafts({});
    }
  }

  return (
    <div className="flex flex-col">
      <DocumentHeaderBar
        backTo={CREDIT_NOTES_LIST_PATH}
        backLabel={t('documents.back')}
        eyebrow={t('purchases.tabs.debitNotes')}
        title={<span className="tabular">{note.noteNumber}</span>}
        status={
          <Badge variant={FINANCIAL_DEBIT_NOTE_STATUS_VARIANT[note.status]} dot>
            {t(`purchases.financialDebitNotes.status.${note.status}`)}
          </Badge>
        }
        actions={
          <Can permission={PURCH_WRITE}>
            <>
              {note.status === 'draft' || note.status === 'cancelled' ? (
                <Can permission={PURCH.cancel}>
                  <Button
                    variant="ghost"
                    className="text-danger hover:bg-danger-soft hover:text-danger"
                    onClick={async () => {
                      if (await run(() => remove.mutateAsync(note.id), 'purchases.financialDebitNotes.deleted', 'purchases.financialDebitNotes.deleteConfirm')) {
                        navigate(CREDIT_NOTES_LIST_PATH, { replace: true });
                      }
                    }}
                  >
                    <Trash2 />
                    {t('common.delete')}
                  </Button>
                </Can>
              ) : null}
              {note.status === 'posted' ? (
                <Can permission={PURCH.cancel}>
                  <Button
                    variant="ghost"
                    className="text-danger hover:bg-danger-soft hover:text-danger"
                    onClick={() => setVoiding(true)}
                  >
                    <Ban />
                    {t('purchases.financialDebitNotes.void')}
                  </Button>
                </Can>
              ) : null}
              {note.status === 'draft' ? (
                <>
                  <Can permission={PURCH.cancel}>
                    <Button
                      variant="outline"
                      disabled={action.isPending}
                      onClick={() => void run(() => action.mutateAsync({ id: note.id, action: 'cancel' }), 'purchases.financialDebitNotes.cancelled')}
                    >
                      {t('purchases.financialDebitNotes.cancel')}
                    </Button>
                  </Can>
                  <Can permission={PURCH.post}>
                    <Button
                      disabled={action.isPending}
                      onClick={() =>
                        void run(
                          () => action.mutateAsync({ id: note.id, action: 'post' }),
                          'purchases.financialDebitNotes.posted',
                          'purchases.financialDebitNotes.postConfirm',
                        )
                      }
                    >
                      <CheckCircle2 />
                      {t('purchases.financialDebitNotes.post')}
                    </Button>
                  </Can>
                </>
              ) : null}
            </>
          </Can>
        }
      />

      <VoidPaymentDialog
        open={voiding}
        onOpenChange={setVoiding}
        number={note.noteNumber}
        paymentDate={note.noteDate}
        description={t('purchases.financialDebitNotes.voidDescription')}
        busy={voidNote.isPending}
        onConfirm={(input) => run(() => voidNote.mutateAsync({ id: note.id, input }), 'payments.void.success')}
      />

      <DocumentBody
        main={
          <>
            {note.voided ? (
              <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2.5 text-sm font-medium text-danger">
                {t('payments.void.notice', { date: formatDate(note.voided.date), reason: note.voided.reason })}
              </p>
            ) : null}
            <SectionCard title={t('documents.info')}>
              <InfoGrid
                items={[
                  ...branchInfo,
                  {
                    label: t('purchases.financialDebitNotes.customer'),
                    value: <Link className="text-primary hover:underline" to={`/purchases/suppliers/${note.supplierId}`}>{note.supplierName}</Link>,
                  },
                  { label: t('purchases.financialDebitNotes.date'), value: <span className="tabular">{formatDate(note.noteDate)}</span> },
                  { label: t('purchases.financialDebitNotes.reason'), value: t(`purchases.financialDebitNotes.reasons.${note.reason}`) },
                  ...(note.reference ? [{ label: t('purchases.financialDebitNotes.reference'), value: note.reference }] : []),
                  ...(note.notes ? [{ label: t('documents.notes'), value: note.notes, wide: true }] : []),
                ]}
              />
            </SectionCard>

            <SectionCard title={t('purchases.financialDebitNotes.lines')} flush>
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-secondary-foreground">
                  <tr>
                    <th className="px-4 py-2 text-start font-medium">{t('purchases.financialDebitNotes.description')}</th>
                    <th className={`px-4 py-2 font-medium ${AMOUNT_CELL}`}>{t('purchases.financialDebitNotes.net')}</th>
                    <th className="px-4 py-2 text-start font-medium">{t('purchases.financialDebitNotes.vat')}</th>
                  </tr>
                </thead>
                <tbody>
                  {note.lines.map((line) => (
                    <tr key={line.id} className="border-t">
                      <td className="px-4 py-2">{line.description}</td>
                      <td className={`px-4 py-2 ${AMOUNT_CELL}`}>
                        <Amount value={line.netAmount.amountMinorUnits} currency={currency} />
                      </td>
                      <td className="px-4 py-2 text-secondary-foreground">
                        {line.taxes.length ? line.taxes.map((tax) => tax.name).join('، ') : t('purchases.financialDebitNotes.noTax')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </SectionCard>

            <SectionCard title={t('purchases.financialDebitNotes.allocations')} flush>
              {note.allocations.length === 0 ? (
                <p className="px-5 py-4 text-sm text-muted-foreground">{t('purchases.financialDebitNotes.noAllocations')}</p>
              ) : (
                <table className="w-full text-sm">
                  <tbody>
                    {note.allocations.map((a) => (
                      <tr key={a.id} className="border-t first:border-t-0">
                        <td className="px-4 py-2">
                          <Link className="text-primary hover:underline" to={ENTITY_ROUTES.purchase_invoice!(a.purchaseInvoiceId)}>
                            {a.invoiceNumber}
                          </Link>
                        </td>
                        <td className={`px-4 py-2 ${AMOUNT_CELL}`}>
                          <Amount value={a.amount.amountMinorUnits} currency={currency} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {note.status === 'posted' && unallocated > 0n && openInvoices.length > 0 ? (
                <Can permission={PURCH.post}>
                  <div className="flex flex-col gap-3 border-t px-5 py-4">
                    <p className="text-sm font-medium">
                      {t('purchases.financialDebitNotes.allocateRemaining', { amount: formatMoney(unallocated.toString(), currency) })}
                    </p>
                    {openInvoices.map((row) => (
                      <div key={row.id} className="flex items-center gap-3 text-sm">
                        <span className="min-w-28 font-medium tabular">{row.invoiceNumber}</span>
                        <span className="flex-1 text-muted-foreground">
                          {t('purchases.financialDebitNotes.openOnInvoice', { amount: formatMoney(row.outstandingMinorUnits, currency) })}
                        </span>
                        <Input
                          className="w-36"
                          inputMode="decimal"
                          dir="ltr"
                          value={drafts[row.id] ?? ''}
                          onChange={(e) => setDrafts((d) => ({ ...d, [row.id]: e.target.value }))}
                        />
                      </div>
                    ))}
                    <div>
                      <Button size="sm" disabled={allocate.isPending} onClick={() => void saveAllocation()}>
                        {t('purchases.financialDebitNotes.allocate')}
                      </Button>
                    </div>
                  </div>
                </Can>
              ) : null}
            </SectionCard>
          </>
        }
        side={
          <>
            {<TotalsPanel
            title={t('purchases.financialDebitNotes.totals')}
            rows={[
              { label: t('purchases.financialDebitNotes.net'), value: formatMoney(note.netAmount.amountMinorUnits, currency) },
              ...(note.vatAmount.amountMinorUnits !== '0'
                ? [{ label: t('purchases.financialDebitNotes.vat'), value: formatMoney(note.vatAmount.amountMinorUnits, currency) }]
                : []),
              ...(note.tableTaxAmount.amountMinorUnits !== '0'
                ? [{ label: t('purchases.financialDebitNotes.tableTax'), value: formatMoney(note.tableTaxAmount.amountMinorUnits, currency) }]
                : []),
              ...(note.withholdingAmount.amountMinorUnits !== '0'
                ? [{ label: t('purchases.financialDebitNotes.withholding'), value: `- ${formatMoney(note.withholdingAmount.amountMinorUnits, currency)}` }]
                : []),
              { label: t('purchases.financialDebitNotes.allocated'), value: formatMoney(note.allocatedAmount.amountMinorUnits, currency), tone: 'muted' as const },
              { label: t('purchases.financialDebitNotes.unallocated'), value: formatMoney(note.unallocatedAmount.amountMinorUnits, currency), tone: 'muted' as const },
            ]}
            totalLabel={t('purchases.financialDebitNotes.total')}
            totalValue={formatMoney(note.totalAmount.amountMinorUnits, currency)}
          />}
            {note ? <DocumentHistory entityType="financial_debit_note" entityId={note.id} /> : null}
          </>
        }
      />
    </div>
  );
}
