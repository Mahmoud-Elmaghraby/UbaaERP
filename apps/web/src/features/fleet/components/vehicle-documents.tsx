import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import type { FleetPaymentMethodDto, VehicleDocumentDto, VehicleDocumentKindDto } from '@erp-platform/contracts';
import {
  Button,
  Can,
  Card,
  CardContent,
  Checkbox,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  PageHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
  toast,
} from '@erp-platform/ui';

import { FLEET } from '../../../lib/permissions';
import { confirmDialog } from '../../../components/feedback/confirm-dialog';
import { AttachmentsPanel } from '../../attachments/components/attachments-panel';
import { decimalToMinorUnits } from '../../../lib/money';
import { Amount } from '../../../components/amount';
import { useBaseCurrency } from '../../settings/queries';
import {
  useDeleteVehicleDocument,
  useFleetOptions,
  useRenewVehicleDocument,
  useSaveVehicleDocument,
  useVehicleDocuments,
  useVehicles,
  useVoidDocumentPayment,
} from '../api/queries';
import { DocumentStatusBadge, NONE, fleetError } from './fleet-common';
import { Field } from './vehicle-form-dialog';
import { PaymentFields } from './vehicle-maintenance';
import { VoidCostDialog } from './fuel';

const KINDS: VehicleDocumentKindDto[] = ['traffic_licence', 'insurance', 'inspection', 'driver_licence', 'other'];

type DialogMode = { mode: 'new'; vehicleId?: string } | { mode: 'edit'; doc: VehicleDocumentDto } | { mode: 'renew'; doc: VehicleDocumentDto };

/** Renewals of one vehicle, or of the whole fleet (drivers' licences included) when no vehicle is given. */
export function VehicleDocumentsSection({ vehicleId }: { vehicleId?: string }) {
  const { t } = useTranslation();
  const [includeRenewed, setIncludeRenewed] = useState(false);
  const { data: docs = [] } = useVehicleDocuments({ vehicleId, includeRenewed });
  const remove = useDeleteVehicleDocument();
  const [dialog, setDialog] = useState<DialogMode | null>(null);
  const [voidingPayment, setVoidingPayment] = useState<VehicleDocumentDto | null>(null);
  const voidPayment = useVoidDocumentPayment();

  async function handleDelete(doc: VehicleDocumentDto) {
    if (!(await confirmDialog(t('fleet.documents.deleteConfirm'), { tone: 'danger' }))) return;
    try {
      await remove.mutateAsync(doc.id);
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label className="flex items-center gap-2 text-sm font-normal">
          <Checkbox checked={includeRenewed} onCheckedChange={(c) => setIncludeRenewed(c === true)} />
          {t('fleet.documents.includeRenewed')}
        </Label>
        <Can permission={FLEET.manage}>
          <Button size="sm" onClick={() => setDialog({ mode: 'new', vehicleId })}>
            <Plus />
            {t('fleet.documents.new')}
          </Button>
        </Can>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t('fleet.documents.kind')}</TableHead>
            {!vehicleId ? <TableHead>{t('fleet.documents.holder')}</TableHead> : null}
            <TableHead>{t('fleet.documents.number')}</TableHead>
            <TableHead>{t('fleet.documents.issuer')}</TableHead>
            <TableHead>{t('fleet.documents.expiry')}</TableHead>
            <TableHead>{t('fleet.documents.statusLabel')}</TableHead>
            <TableHead>{t('fleet.payment.cost')}</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {docs.length === 0 ? (
            <TableRow>
              <TableCell colSpan={8} className="py-6 text-center text-sm text-muted-foreground">
                {t('fleet.documents.empty')}
              </TableCell>
            </TableRow>
          ) : null}
          {docs.map((doc) => (
            <TableRow key={doc.id} className={doc.status === 'renewed' ? 'text-muted-foreground' : ''}>
              <TableCell>{doc.kind === 'other' ? doc.title : t(`fleet.documents.kinds.${doc.kind}`)}</TableCell>
              {!vehicleId ? (
                <TableCell>
                  {doc.vehicleId ? (
                    <Link className="text-primary hover:underline" to={`/fleet/vehicles/${doc.vehicleId}`}>
                      {doc.vehiclePlate}
                    </Link>
                  ) : null}
                  {doc.holderName ? <span>{doc.vehicleId ? ' — ' : ''}{doc.holderName}</span> : null}
                </TableCell>
              ) : null}
              <TableCell>{doc.documentNumber ?? '—'}</TableCell>
              <TableCell>{doc.issuer ?? '—'}</TableCell>
              <TableCell className="whitespace-nowrap">{doc.expiryDate}</TableCell>
              <TableCell>
                <DocumentStatusBadge status={doc.status} daysLeft={doc.daysLeft} />
              </TableCell>
              <TableCell>
                {doc.cost ? (
                  <span className={doc.paymentVoidedAt ? 'line-through' : ''}>
                    <Amount value={doc.cost.amountMinorUnits} currency={doc.cost.currency} />
                  </span>
                ) : (
                  '—'
                )}
                {doc.paymentMethod !== 'none' ? (
                  <div className="text-xs text-muted-foreground">
                    {doc.paymentVoidedAt ? t('fleet.payment.voided') : doc.paymentMethod === 'treasury' ? doc.treasuryName : doc.supplierName}
                  </div>
                ) : null}
              </TableCell>
              <TableCell className="whitespace-nowrap text-end">
                {doc.status !== 'renewed' ? (
                  <Can permission={FLEET.manage}>
                    <Button variant="ghost" size="sm" onClick={() => setDialog({ mode: 'renew', doc })}>
                      {t('fleet.documents.renew')}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setDialog({ mode: 'edit', doc })}>
                      {t('common.edit')}
                    </Button>
                    {doc.paymentMethod !== 'none' && !doc.paymentVoidedAt ? (
                      <Button variant="ghost" size="sm" onClick={() => setVoidingPayment(doc)}>
                        {t('fleet.payment.void')}
                      </Button>
                    ) : (
                      <Button variant="ghost" size="sm" onClick={() => handleDelete(doc)}>
                        {t('common.delete')}
                      </Button>
                    )}
                  </Can>
                ) : null}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <DocumentDialog value={dialog} onClose={() => setDialog(null)} />
      <VoidCostDialog
        open={voidingPayment !== null}
        title={t('fleet.payment.voidTitle')}
        pending={voidPayment.isPending}
        onSubmit={async (input) => {
          if (voidingPayment) await voidPayment.mutateAsync({ id: voidingPayment.id, ...input });
        }}
        onClose={() => setVoidingPayment(null)}
      />
    </div>
  );
}

/** «الرخص والتأمين» — every current renewal of the fleet. */
export function VehicleDocumentsPage() {
  const { t } = useTranslation();
  return (
    <div className="grid gap-6">
      <PageHeader title={t('fleet.documents.title')} description={t('fleet.documents.subtitle')} />
      <Card>
        <CardContent className="p-4">
          <VehicleDocumentsSection />
        </CardContent>
      </Card>
    </div>
  );
}

interface DocForm {
  vehicleId: string;
  holder: string;
  holderName: string;
  kind: VehicleDocumentKindDto;
  title: string;
  documentNumber: string;
  issuer: string;
  startDate: string;
  expiryDate: string;
  remindDays: string;
  notes: string;
  /** Migration 0161: the renewal's cost and how it was paid (new / renew only). */
  cost: string;
  paymentMethod: FleetPaymentMethodDto;
  treasuryId: string | null;
  supplierId: string | null;
}

function DocumentDialog({ value, onClose }: { value: DialogMode | null; onClose: () => void }) {
  const { t } = useTranslation();
  const save = useSaveVehicleDocument();
  const renew = useRenewVehicleDocument();
  const open = value !== null;
  const { data: vehicles = [] } = useVehicles({});
  const { data: options } = useFleetOptions(open);
  const [form, setForm] = useState<DocForm>(empty());
  const set = <K extends keyof DocForm>(key: K, v: DocForm[K]) => setForm((f) => ({ ...f, [key]: v }));
  const doc = value && value.mode !== 'new' ? value.doc : null;
  const currency = useBaseCurrency();

  useEffect(() => {
    if (!value) return;
    if (value.mode === 'new') setForm({ ...empty(), vehicleId: value.vehicleId ?? NONE });
    else {
      const d = value.doc;
      setForm({
        vehicleId: d.vehicleId ?? NONE,
        holder: d.employeeId ?? NONE,
        holderName: '',
        kind: d.kind,
        title: d.title ?? '',
        documentNumber: value.mode === 'renew' ? '' : (d.documentNumber ?? ''),
        issuer: d.issuer ?? '',
        startDate: value.mode === 'renew' ? d.expiryDate : (d.startDate ?? ''),
        expiryDate: value.mode === 'renew' ? '' : d.expiryDate,
        remindDays: String(d.remindDays),
        notes: value.mode === 'renew' ? '' : (d.notes ?? ''),
        cost: '',
        paymentMethod: 'none',
        treasuryId: null,
        supplierId: null,
      });
    }
  }, [value]);

  const text = (v: string) => (v.trim() === '' ? null : v.trim());

  async function submit() {
    if (!value) return;
    if (!form.expiryDate) {
      toast.error(t('fleet.documents.expiryRequired'));
      return;
    }
    let costMinorUnits = '0';
    try {
      costMinorUnits = form.cost.trim() ? decimalToMinorUnits(form.cost.trim()) : '0';
    } catch {
      toast.error(t('fleet.payment.badCost'));
      return;
    }
    if (form.paymentMethod !== 'none' && costMinorUnits === '0') {
      toast.error(t('fleet.payment.costRequired'));
      return;
    }
    if (form.paymentMethod === 'supplier' && !form.supplierId) {
      toast.error(t('fleet.payment.pickSupplier'));
      return;
    }
    const payment = {
      costMinorUnits,
      paymentMethod: form.paymentMethod,
      treasuryId: form.paymentMethod === 'treasury' ? form.treasuryId : null,
      supplierId: form.paymentMethod === 'supplier' ? form.supplierId : null,
    };
    const fields = {
      title: text(form.title),
      documentNumber: text(form.documentNumber),
      issuer: text(form.issuer),
      startDate: form.startDate || null,
      expiryDate: form.expiryDate,
      remindDays: Number(form.remindDays || '30'),
      notes: text(form.notes),
    };
    try {
      if (value.mode === 'renew') await renew.mutateAsync({ id: value.doc.id, input: { ...fields, ...payment } });
      else if (value.mode === 'edit') await save.mutateAsync({ id: value.doc.id, input: fields });
      else
        await save.mutateAsync({
          input: {
            ...fields,
            ...payment,
            kind: form.kind,
            vehicleId: form.vehicleId !== NONE ? form.vehicleId : null,
            employeeId: form.holder !== NONE ? form.holder : null,
            holderName: form.holder === NONE ? text(form.holderName) : null,
          },
        });
      toast.success(t('fleet.form.saved'));
      onClose();
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  const title = value?.mode === 'renew' ? t('fleet.documents.renewTitle') : value?.mode === 'edit' ? t('fleet.documents.editTitle') : t('fleet.documents.new');
  const isNew = value?.mode === 'new';
  return (
    <Dialog open={open} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          {isNew ? (
            <>
              <Field label={t('fleet.documents.kind')}>
                <Select value={form.kind} onValueChange={(v) => set('kind', v as VehicleDocumentKindDto)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {KINDS.map((k) => (
                      <SelectItem key={k} value={k}>
                        {t(`fleet.documents.kinds.${k}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field label={t('fleet.vehicle')}>
                <Select value={form.vehicleId} onValueChange={(v) => set('vehicleId', v)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>{t('fleet.form.none')}</SelectItem>
                    {vehicles.map((v) => (
                      <SelectItem key={v.id} value={v.id}>
                        {v.plateNumber}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              {form.kind === 'driver_licence' || form.vehicleId === NONE ? (
                <>
                  <Field label={t('fleet.documents.holder')}>
                    <Select value={form.holder} onValueChange={(v) => set('holder', v)}>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NONE}>{t('fleet.drivers.byName')}</SelectItem>
                        {(options?.employees ?? []).map((e) => (
                          <SelectItem key={e.id} value={e.id}>
                            {e.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                  {form.holder === NONE ? (
                    <Field label={t('fleet.drivers.name')}>
                      <Input value={form.holderName} onChange={(e) => set('holderName', e.target.value)} />
                    </Field>
                  ) : null}
                </>
              ) : null}
            </>
          ) : (
            <p className="text-sm text-muted-foreground sm:col-span-2">
              {doc ? `${doc.kind === 'other' ? doc.title : t(`fleet.documents.kinds.${doc.kind}`)} — ${doc.vehiclePlate ?? doc.holderName ?? ''}` : null}
            </p>
          )}
          {form.kind === 'other' ? (
            <Field label={t('fleet.documents.titleLabel')} required>
              <Input value={form.title} onChange={(e) => set('title', e.target.value)} />
            </Field>
          ) : null}
          <Field label={t('fleet.documents.number')}>
            <Input value={form.documentNumber} onChange={(e) => set('documentNumber', e.target.value)} />
          </Field>
          <Field label={t('fleet.documents.issuer')}>
            <Input value={form.issuer} onChange={(e) => set('issuer', e.target.value)} placeholder={t('fleet.documents.issuerPlaceholder')} />
          </Field>
          <Field label={t('fleet.documents.start')}>
            <Input type="date" value={form.startDate} onChange={(e) => set('startDate', e.target.value)} />
          </Field>
          <Field label={t('fleet.documents.expiry')} required>
            <Input type="date" value={form.expiryDate} onChange={(e) => set('expiryDate', e.target.value)} />
          </Field>
          <Field label={t('fleet.documents.remindDays')} hint={t('fleet.documents.remindHint')}>
            <Input type="number" value={form.remindDays} onChange={(e) => set('remindDays', e.target.value)} />
          </Field>
          {value?.mode !== 'edit' ? (
            <div className="grid gap-4 sm:col-span-2">
              <Field label={t('fleet.payment.cost')} hint={t('fleet.payment.costHint')}>
                <Input inputMode="decimal" value={form.cost} onChange={(e) => set('cost', e.target.value)} />
              </Field>
              <PaymentFields
                method={form.paymentMethod}
                onMethod={(m) => set('paymentMethod', m)}
                treasuryId={form.treasuryId}
                onTreasury={(id) => set('treasuryId', id)}
                currency={currency}
                supplierHint={t('fleet.payment.documentSupplierHint')}
                showSupplier
                supplierId={form.supplierId}
                onSupplier={(id) => set('supplierId', id)}
              />
            </div>
          ) : null}
          <div className="sm:col-span-2">
            <Field label={t('fleet.fields.notes')}>
              <Textarea rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} />
            </Field>
          </div>
          {value?.mode === 'edit' ? (
            <div className="sm:col-span-2">
              <AttachmentsPanel entityType="vehicle_document" entityId={value.doc.id} />
            </div>
          ) : null}
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button onClick={submit} disabled={save.isPending || renew.isPending}>
            {t('common.save')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function empty(): DocForm {
  return {
    vehicleId: NONE,
    holder: NONE,
    holderName: '',
    kind: 'traffic_licence',
    title: '',
    documentNumber: '',
    issuer: '',
    startDate: '',
    expiryDate: '',
    remindDays: '30',
    notes: '',
    cost: '',
    paymentMethod: 'none',
    treasuryId: null,
    supplierId: null,
  };
}
