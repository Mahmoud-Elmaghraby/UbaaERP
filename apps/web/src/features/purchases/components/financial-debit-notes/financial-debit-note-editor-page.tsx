import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { FinancialNoteReasonDto } from '@erp-platform/contracts';
import { financialNoteReasonSchema } from '@erp-platform/contracts';
import {
  Button,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Textarea,
  toast,
} from '@erp-platform/ui';
import { Plus, Save, Trash2 } from 'lucide-react';

import { useBaseCurrency } from '../../../settings/queries';
import { useCreateFinancialDebitNote, useSupplierOpenInvoices } from '../../api/financial-debit-notes/queries';
import { SupplierPicker } from '../../lib/supplier-picker';
import { ApiError } from '../../../../lib/api-client';
import { decimalToMinorUnits, formatMoney } from '../../../../lib/money';
import { todayIso } from '../../../../lib/format-date';
import { DocumentBody, DocumentHeaderBar, SectionCard } from '../../../../components/document/document-layout';
import { TaxRuleSelect } from '../../../../components/document/tax-rule-select';
import { useTaxesInUse } from '../../../../components/taxes/use-document-taxes';
import { FINANCIAL_DEBIT_NOTES_PATH, CREDIT_NOTES_LIST_PATH } from './financial-debit-note-status';

interface DraftLine {
  key: number;
  description: string;
  amount: string;
  vatRuleId: string | null;
}

const NONE = '__none__';

/**
 * New financial debit note: customer, reason, optional invoice (settled on posting), and lines of
 * description + amount + VAT. With an invoice chosen, lines can follow the invoice's taxes.
 */
export function FinancialDebitNoteEditorPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const baseCurrency = useBaseCurrency();
  const taxesInUse = useTaxesInUse('purchases');
  const create = useCreateFinancialDebitNote();

  const [supplierId, setCustomerId] = useState<string | null>(params.get('supplierId'));
  const [invoiceId, setInvoiceId] = useState<string | null>(params.get('purchaseInvoiceId'));
  const [noteDate, setNoteDate] = useState(todayIso());
  const [reason, setReason] = useState<FinancialNoteReasonDto>('discount');
  const [followInvoiceTax, setFollowInvoiceTax] = useState(true);
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([{ key: 1, description: '', amount: '', vatRuleId: null }]);

  const { data: invoices } = useSupplierOpenInvoices(supplierId);
  const openInvoices = useMemo(
    () => (invoices ?? []).filter((row) => row.status === 'posted' && BigInt(row.outstandingMinorUnits) > 0n),
    [invoices],
  );
  const invoice = openInvoices.find((row) => row.id === invoiceId);
  const currency = invoice?.currency || baseCurrency || 'EGP';
  const useInvoiceTax = Boolean(invoiceId) && followInvoiceTax;

  const parsed = lines.map((line) => {
    try {
      return line.amount.trim() ? BigInt(decimalToMinorUnits(line.amount.trim())) : 0n;
    } catch {
      return -1n;
    }
  });
  const valid =
    Boolean(supplierId) && lines.length > 0 && lines.every((line, i) => line.description.trim() && parsed[i]! > 0n);
  const totalEntered = parsed.reduce((sum, v) => (v > 0n ? sum + v : sum), 0n);

  function update(key: number, patch: Partial<DraftLine>) {
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  }

  async function save() {
    if (!valid || !supplierId) return;
    try {
      const note = await create.mutateAsync({
        supplierId,
        noteDate,
        reason,
        purchaseInvoiceId: invoiceId,
        reference: reference.trim() || null,
        notes: notes.trim() || null,
        lines: lines.map((line, i) => ({
          description: line.description.trim(),
          amount: { amountMinorUnits: parsed[i]!.toString(), currency },
          taxRuleIds: useInvoiceTax || !taxesInUse ? (taxesInUse ? undefined : []) : line.vatRuleId ? [line.vatRuleId] : [],
        })),
      });
      toast.success(t('purchases.financialDebitNotes.created'));
      navigate(`${FINANCIAL_DEBIT_NOTES_PATH}/${note.id}`, { replace: true });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('common.error'));
    }
  }

  return (
    <div className="flex flex-col">
      <DocumentHeaderBar
        backTo={CREDIT_NOTES_LIST_PATH}
        backLabel={t('documents.back')}
        eyebrow={t('purchases.tabs.debitNotes')}
        title={t('purchases.financialDebitNotes.new')}
        actions={
          <Button disabled={!valid || create.isPending} onClick={() => void save()}>
            <Save />
            {t('purchases.financialDebitNotes.saveDraft')}
          </Button>
        }
      />
      <DocumentBody
        main={
          <>
            <SectionCard title={t('documents.info')}>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <div className="grid gap-2">
                  <Label>{t('purchases.financialDebitNotes.customer')}</Label>
                  <SupplierPicker
                    value={supplierId}
                    onChange={(id) => {
                      setCustomerId(id);
                      setInvoiceId(null);
                    }}
                  />
                </div>
                <div className="grid gap-2">
                  <Label>{t('purchases.financialDebitNotes.invoice')}</Label>
                  <Select
                    value={invoiceId ?? NONE}
                    onValueChange={(v) => setInvoiceId(v === NONE ? null : v)}
                    disabled={!supplierId}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>{t('purchases.financialDebitNotes.onAccount')}</SelectItem>
                      {openInvoices.map((row) => (
                        <SelectItem key={row.id} value={row.id}>
                          {row.invoiceNumber} — {formatMoney(row.outstandingMinorUnits, row.currency)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="fcn-date">{t('purchases.financialDebitNotes.date')}</Label>
                  <Input id="fcn-date" type="date" value={noteDate} onChange={(e) => setNoteDate(e.target.value)} />
                </div>
                <div className="grid gap-2">
                  <Label>{t('purchases.financialDebitNotes.reason')}</Label>
                  <Select value={reason} onValueChange={(v) => setReason(v as FinancialNoteReasonDto)}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {financialNoteReasonSchema.options.map((option) => (
                        <SelectItem key={option} value={option}>
                          {t(`purchases.financialDebitNotes.reasons.${option}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="fcn-ref">{t('purchases.financialDebitNotes.reference')}</Label>
                  <Input id="fcn-ref" value={reference} maxLength={200} onChange={(e) => setReference(e.target.value)} />
                </div>
                {invoiceId && taxesInUse ? (
                  <div className="flex items-center gap-3 self-end pb-2">
                    <Switch id="fcn-follow-tax" checked={followInvoiceTax} onCheckedChange={setFollowInvoiceTax} />
                    <Label htmlFor="fcn-follow-tax">{t('purchases.financialDebitNotes.followInvoiceTax')}</Label>
                  </div>
                ) : null}
              </div>
            </SectionCard>

            <SectionCard
              title={t('purchases.financialDebitNotes.lines')}
              actions={
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setLines((current) => [...current, { key: Date.now(), description: '', amount: '', vatRuleId: null }])
                  }
                >
                  <Plus />
                  {t('purchases.financialDebitNotes.addLine')}
                </Button>
              }
            >
              <div className="flex flex-col gap-3">
                {lines.map((line) => (
                  <div key={line.key} className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_160px_220px_auto]">
                    <div className="grid gap-1.5">
                      <Label>{t('purchases.financialDebitNotes.description')}</Label>
                      <Input
                        value={line.description}
                        maxLength={500}
                        placeholder={t('purchases.financialDebitNotes.descriptionPlaceholder')}
                        onChange={(e) => update(line.key, { description: e.target.value })}
                      />
                    </div>
                    <div className="grid gap-1.5">
                      <Label>{t('purchases.financialDebitNotes.amount')}</Label>
                      <Input
                        inputMode="decimal"
                        dir="ltr"
                        value={line.amount}
                        onChange={(e) => update(line.key, { amount: e.target.value })}
                      />
                    </div>
                    <div className="grid gap-1.5">
                      {taxesInUse && !useInvoiceTax ? (
                        <>
                          <Label>{t('purchases.financialDebitNotes.vat')}</Label>
                          <TaxRuleSelect
                            kind="vat"
                            scope="purchases"
                            value={line.vatRuleId}
                            onChange={(id) => update(line.key, { vatRuleId: id })}
                            noneLabel={t('purchases.financialDebitNotes.noTax')}
                          />
                        </>
                      ) : null}
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t('common.delete')}
                      disabled={lines.length === 1}
                      onClick={() => setLines((current) => current.filter((l) => l.key !== line.key))}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                ))}
                <p className="text-sm text-muted-foreground">
                  {t('purchases.financialDebitNotes.enteredTotal', { amount: formatMoney(totalEntered.toString(), currency) })}
                </p>
              </div>
            </SectionCard>

            <SectionCard title={t('documents.notes')}>
              <Textarea rows={3} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </SectionCard>
          </>
        }
      />
    </div>
  );
}
