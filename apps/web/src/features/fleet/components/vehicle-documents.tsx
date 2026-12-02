import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import type { ColumnDef } from '@tanstack/react-table';
import type { FleetPaymentMethodDto, VehicleDocumentDto, VehicleDocumentKindDto } from '@erp-platform/contracts';
import {
  Button,
  Can,
  Card,
  CardContent,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  PageHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
  toast,
} from '@erp-platform/ui';

import { FLEET } from '../../../lib/permissions';
import { confirmDialog } from '../../../components/feedback/confirm-dialog';
import { AttachmentsPanel } from '../../attachments/components/attachments-panel';
import { decimalToMinorUnits, minorUnitsToDecimalString } from '../../../lib/money';
import { Amount } from '../../../components/amount';
import { ServerDocumentList } from '../../../components/list/server-document-list';
import { SelectFilter } from '../../../components/list/select-filter';
import { useBaseCurrency } from '../../settings/queries';
import {
  useDeleteVehicleDocument,
  useFleetOptions,
  useRenewVehicleDocument,
  useSaveVehicleDocument,
  useVehicles,
  useVoidDocumentPayment,
} from '../api/queries';
import { DocumentStatusBadge, NONE, fleetError } from './fleet-common';
import { Field } from './vehicle-form-dialog';
import { PaymentFields } from './vehicle-maintenance';
import { VoidCostDialog } from './fuel';

const KINDS: VehicleDocumentKindDto[] = ['traffic_licence', 'insurance', 'inspection', 'driver_licence', 'other'];

type DialogMode = { mode: 'new'; vehicleId?: string } | { mode: 'edit'; doc: VehicleDocumentDto } | { mode: 'renew'; doc: VehicleDocumentDto };

type DocTab = 'current' | 'due_soon' | 'expired' | 'valid' | 'renewed' | 'all';
const DOC_TABS: readonly DocTab[] = ['current', 'due_soon', 'expired', 'valid', 'renewed', 'all'];
const DOC_FILTER_KEYS = ['vehicle', 'kind'] as const;
const docTabQuery = (tab: DocTab) => (tab === 'all' ? {} : tab === 'current' ? { current: true } : { status: tab });

/**
 * Renewals of one vehicle, or of the whole fleet (drivers' licences included) when no vehicle is given —
 * server-paged (gap #59), soonest expiry first: tabs current / due soon / expired / valid / renewed (history) / all
 * with counts, vehicle (fleet-wide) and kind filters, expiry date, search by number / plate / holder / issuer.
 */
export function VehicleDocumentsSection({ vehicleId }: { vehicleId?: string }) {
  const { t } = useTranslation();
  const fleetWide = !vehicleId;
  const baseQuery = useMemo(() => (vehicleId ? { vehicleId } : undefined), [vehicleId]);
  const { data: vehicles = [] } = useVehicles({ includeRetired: true });
  const vehicleOptions = useMemo(() => vehicles.map((v) => ({ id: v.id, name: `${v.plateNumber} · ${v.code}` })), [vehicles]);
  const kindOptions = useMemo(() => KINDS.map((k) => ({ id: k, name: t(`fleet.documents.kinds.${k}`) })), [t]);
  const remove = useDeleteVehicleDocument();
  const [dialog, setDialog] = useState<DialogMode | null>(null);
  const [voidingPayment, setVoidingPayment] = useState<VehicleDocumentDto | null>(null);
  const voidPayment = useVoidDocumentPayment();

  const removeDocument = remove.mutateAsync;
  const columns = useMemo<ColumnDef<VehicleDocumentDto>[]>(() => {
    async function handleDelete(doc: VehicleDocumentDto) {
      if (!(await confirmDialog(t('fleet.documents.deleteConfirm'), { tone: 'danger' }))) return;
      try {
        await removeDocument(doc.id);
      } catch (err) {
        fleetError(err, t('common.error'));
      }
    }
    return [
      {
        id: 'kind',
        header: t('fleet.documents.kind'),
        cell: ({ row }) => (row.original.kind === 'other' ? row.original.title : t(`fleet.documents.kinds.${row.original.kind}`)),
      },
      ...(fleetWide
        ? [
            {
              id: 'holder',
              header: t('fleet.documents.holder'),
              cell: ({ row }) => {
                const doc = row.original;
                return (
                  <>
                    {doc.vehicleId ? (
                      <Link className="text-primary hover:underline" to={`/fleet/vehicles/${doc.vehicleId}`} onClick={(e) => e.stopPropagation()}>
                        {doc.vehiclePlate}
                      </Link>
                    ) : null}
                    {doc.holderName ? <span>{doc.vehicleId ? ' — ' : ''}{doc.holderName}</span> : null}
                  </>
                );
              },
            } satisfies ColumnDef<VehicleDocumentDto>,
          ]
        : []),
      { id: 'number', header: t('fleet.documents.number'), cell: ({ row }) => row.original.documentNumber ?? '—' },
      { id: 'issuer', header: t('fleet.documents.issuer'), cell: ({ row }) => row.original.issuer ?? '—' },
      { id: 'expiry', header: t('fleet.documents.expiry'), cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{row.original.expiryDate}</span> },
      {
        id: 'status',
        header: t('fleet.documents.statusLabel'),
        cell: ({ row }) => <DocumentStatusBadge status={row.original.status} daysLeft={row.original.daysLeft} />,
      },
      {
        id: 'cost',
        header: t('fleet.payment.cost'),
        cell: ({ row }) => {
          const doc = row.original;
          return (
            <>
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
            </>
          );
        },
      },
      {
        id: 'actions',
        header: '',
        cell: ({ row }) => {
          const doc = row.original;
          return doc.status !== 'renewed' ? (
            <div className="whitespace-nowrap text-end">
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
                  <Button variant="ghost" size="sm" onClick={() => void handleDelete(doc)}>
                    {t('common.delete')}
                  </Button>
                )}
              </Can>
            </div>
          ) : null;
        },
      },
    ];
  }, [t, fleetWide, removeDocument]);

  return (
    <div className="grid gap-3">
      <Can permission={FLEET.manage}>
        <div>
          <Button size="sm" onClick={() => setDialog({ mode: 'new', vehicleId })}>
            <Plus />
            {t('fleet.documents.new')}
          </Button>
        </div>
      </Can>
      <ServerDocumentList<VehicleDocumentDto, DocTab>
        embedded
        title={t('fleet.documents.title')}
        path="/vehicle-documents"
        queryKey={['fleet', 'documents']}
        tabs={DOC_TABS}
        tabLabel={(tab) => t(`fleet.documents.tabs.${tab}`)}
        tabQuery={docTabQuery}
        baseQuery={baseQuery}
        extraFilterKeys={DOC_FILTER_KEYS}
        extraQuery={(params) => ({
          // Not on a vehicle's own tab: a vehicleId key here would override baseQuery's.
          ...(fleetWide ? { vehicleId: params.get('vehicle') ?? undefined } : {}),
          kind: params.get('kind') ?? undefined,
        })}
        toolbarExtra={({ params, update }) => (
          <>
            {fleetWide ? (
              <SelectFilter
                value={params.get('vehicle')}
                onChange={(vehicle) => update({ vehicle })}
                options={vehicleOptions}
                allLabel={t('fleet.allVehicles')}
                label={t('fleet.vehicle')}
                className="w-52"
              />
            ) : null}
            <SelectFilter
              value={params.get('kind')}
              onChange={(kind) => update({ kind })}
              options={kindOptions}
              allLabel={t('fleet.documents.allKinds')}
              label={t('fleet.documents.kind')}
            />
          </>
        )}
        branches={false}
        columns={columns}
        searchPlaceholder={t('fleet.documents.search')}
        exportSpec={{
          fileName: 'vehicle-documents',
          header: [
            t('fleet.documents.kind'),
            t('fleet.documents.holder'),
            t('fleet.documents.number'),
            t('fleet.documents.issuer'),
            t('fleet.documents.expiry'),
            t('fleet.documents.statusLabel'),
            t('fleet.payment.cost'),
          ],
          row: (doc) => [
            doc.kind === 'other' ? (doc.title ?? '') : t(`fleet.documents.kinds.${doc.kind}`),
            [doc.vehiclePlate, doc.holderName].filter(Boolean).join(' — '),
            doc.documentNumber ?? '',
            doc.issuer ?? '',
            doc.expiryDate,
            t(`fleet.documents.status.${doc.status}`),
            doc.cost && !doc.paymentVoidedAt ? Number(minorUnitsToDecimalString(doc.cost.amountMinorUnits)) : null,
          ],
        }}
      />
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
