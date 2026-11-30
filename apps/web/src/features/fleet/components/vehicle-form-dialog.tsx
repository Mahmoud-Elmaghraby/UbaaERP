import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import type {
  CreateVehicleDto,
  UpdateVehicleDto,
  VehicleDto,
  VehicleFuelTypeDto,
  VehicleOwnershipDto,
  VehicleStatusDto,
  VehicleTypeDto,
} from '@erp-platform/contracts';
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
  toast,
  useHasFeature,
} from '@erp-platform/ui';

import { useBranches } from '../../settings/queries';
import { FEATURE_KEYS } from '../../../lib/feature-keys';
import { useFleetOptions, useSaveVehicle } from '../api/queries';
import { NONE, fleetError } from './fleet-common';

const TYPES: VehicleTypeDto[] = ['van', 'pickup', 'truck', 'car', 'motorcycle', 'other'];
const FUELS: VehicleFuelTypeDto[] = ['petrol', 'diesel', 'gas', 'electric', 'other'];
const STATUSES: VehicleStatusDto[] = ['active', 'in_workshop', 'out_of_service', 'retired'];

interface FormState {
  plateNumber: string;
  vehicleType: VehicleTypeDto;
  make: string;
  model: string;
  modelYear: string;
  color: string;
  chassisNumber: string;
  engineNumber: string;
  fuelType: VehicleFuelTypeDto;
  tankCapacityLiters: string;
  branchId: string;
  status: VehicleStatusDto;
  ownership: VehicleOwnershipDto;
  fixedAssetId: string;
  warehouseId: string;
  acquisitionDate: string;
  notes: string;
  odometer: string;
  driverEmployeeId: string;
  driverName: string;
}

function initial(vehicle: VehicleDto | null): FormState {
  return {
    plateNumber: vehicle?.plateNumber ?? '',
    vehicleType: vehicle?.vehicleType ?? 'van',
    make: vehicle?.make ?? '',
    model: vehicle?.model ?? '',
    modelYear: vehicle?.modelYear ? String(vehicle.modelYear) : '',
    color: vehicle?.color ?? '',
    chassisNumber: vehicle?.chassisNumber ?? '',
    engineNumber: vehicle?.engineNumber ?? '',
    fuelType: vehicle?.fuelType ?? 'petrol',
    tankCapacityLiters: vehicle?.tankCapacityLiters ? String(vehicle.tankCapacityLiters) : '',
    branchId: vehicle?.branchId ?? '',
    status: vehicle?.status ?? 'active',
    ownership: vehicle?.ownership ?? 'owned',
    fixedAssetId: vehicle?.fixedAssetId ?? NONE,
    warehouseId: vehicle?.warehouseId ?? NONE,
    acquisitionDate: vehicle?.acquisitionDate ?? '',
    notes: vehicle?.notes ?? '',
    odometer: '',
    driverEmployeeId: NONE,
    driverName: '',
  };
}

const text = (value: string) => (value.trim() === '' ? null : value.trim());

/** Add a vehicle or edit its file (migration 0160). The cost centre is made with the vehicle. */
export function VehicleFormDialog({ open, vehicle, onClose }: { open: boolean; vehicle: VehicleDto | null; onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const save = useSaveVehicle();
  const { data: branches = [] } = useBranches();
  const { data: options } = useFleetOptions(open);
  const vansOn = useHasFeature(FEATURE_KEYS.SALES_VANS);
  const assetsOn = useHasFeature(FEATURE_KEYS.FIXED_ASSETS);
  const [form, setForm] = useState<FormState>(initial(vehicle));
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value }));

  useEffect(() => {
    if (!open) return;
    const next = initial(vehicle);
    if (!vehicle && branches.length > 0) next.branchId = branches.find((b) => b.isMain)?.id ?? branches[0]!.id;
    setForm(next);
  }, [open, vehicle, branches.length]);

  async function submit() {
    if (!form.plateNumber.trim() || !form.branchId) {
      toast.error(t('fleet.form.required'));
      return;
    }
    const common: UpdateVehicleDto = {
      plateNumber: form.plateNumber.trim(),
      vehicleType: form.vehicleType,
      make: text(form.make),
      model: text(form.model),
      modelYear: form.modelYear ? Number(form.modelYear) : null,
      color: text(form.color),
      chassisNumber: text(form.chassisNumber),
      engineNumber: text(form.engineNumber),
      fuelType: form.fuelType,
      tankCapacityLiters: form.tankCapacityLiters ? Number(form.tankCapacityLiters) : null,
      branchId: form.branchId,
      status: form.status,
      ownership: form.ownership,
      fixedAssetId: form.ownership === 'owned' && form.fixedAssetId !== NONE ? form.fixedAssetId : null,
      warehouseId: form.warehouseId !== NONE ? form.warehouseId : null,
      acquisitionDate: form.acquisitionDate || null,
      notes: text(form.notes),
    };
    try {
      if (vehicle) {
        await save.mutateAsync({ id: vehicle.id, input: common });
        toast.success(t('fleet.form.saved'));
        onClose();
      } else {
        const input: CreateVehicleDto = {
          ...common,
          plateNumber: form.plateNumber.trim(),
          branchId: form.branchId,
          vehicleType: form.vehicleType,
          fuelType: form.fuelType,
          status: form.status,
          ownership: form.ownership,
          ...(form.odometer ? { odometer: Number(form.odometer) } : {}),
          driverEmployeeId: form.driverEmployeeId !== NONE ? form.driverEmployeeId : null,
          driverName: form.driverEmployeeId === NONE ? text(form.driverName) : null,
        };
        const created = await save.mutateAsync({ input });
        toast.success(t('fleet.form.created'));
        onClose();
        navigate(`/fleet/vehicles/${created.id}`);
      }
    } catch (err) {
      fleetError(err, t('common.error'));
    }
  }

  const freeVans = (options?.vanWarehouses ?? []).filter((w) => !w.vehicleId || w.vehicleId === vehicle?.id);
  const freeAssets = (options?.fixedAssets ?? []).filter((a) => !a.vehicleId || a.vehicleId === vehicle?.id);

  return (
    <Dialog open={open} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{vehicle ? t('fleet.form.editTitle', { plate: vehicle.plateNumber }) : t('fleet.form.newTitle')}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t('fleet.fields.plateNumber')} required>
            <Input value={form.plateNumber} onChange={(e) => set('plateNumber', e.target.value)} placeholder={t('fleet.form.platePlaceholder')} />
          </Field>
          <Field label={t('fleet.fields.vehicleType')}>
            <Select value={form.vehicleType} onValueChange={(v) => set('vehicleType', v as VehicleTypeDto)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TYPES.map((type) => (
                  <SelectItem key={type} value={type}>
                    {t(`fleet.types.${type}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label={t('fleet.fields.branch')} required>
            <Select value={form.branchId} onValueChange={(v) => set('branchId', v)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {branches.map((b) => (
                  <SelectItem key={b.id} value={b.id}>
                    {b.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label={t('fleet.fields.make')}>
            <Input value={form.make} onChange={(e) => set('make', e.target.value)} />
          </Field>
          <Field label={t('fleet.fields.model')}>
            <Input value={form.model} onChange={(e) => set('model', e.target.value)} />
          </Field>
          <Field label={t('fleet.fields.modelYear')}>
            <Input type="number" value={form.modelYear} onChange={(e) => set('modelYear', e.target.value)} />
          </Field>
          <Field label={t('fleet.fields.color')}>
            <Input value={form.color} onChange={(e) => set('color', e.target.value)} />
          </Field>
          <Field label={t('fleet.fields.chassisNumber')}>
            <Input value={form.chassisNumber} onChange={(e) => set('chassisNumber', e.target.value)} />
          </Field>
          <Field label={t('fleet.fields.engineNumber')}>
            <Input value={form.engineNumber} onChange={(e) => set('engineNumber', e.target.value)} />
          </Field>
          <Field label={t('fleet.fields.fuelType')}>
            <Select value={form.fuelType} onValueChange={(v) => set('fuelType', v as VehicleFuelTypeDto)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {FUELS.map((fuel) => (
                  <SelectItem key={fuel} value={fuel}>
                    {t(`fleet.fuels.${fuel}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label={t('fleet.fields.tankCapacity')}>
            <Input type="number" value={form.tankCapacityLiters} onChange={(e) => set('tankCapacityLiters', e.target.value)} />
          </Field>
          <Field label={t('fleet.fields.status')}>
            <Select value={form.status} onValueChange={(v) => set('status', v as VehicleStatusDto)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STATUSES.map((status) => (
                  <SelectItem key={status} value={status}>
                    {t(`fleet.status.${status}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label={t('fleet.fields.ownership')}>
            <Select value={form.ownership} onValueChange={(v) => set('ownership', v as VehicleOwnershipDto)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="owned">{t('fleet.ownership.owned')}</SelectItem>
                <SelectItem value="rented">{t('fleet.ownership.rented')}</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          {assetsOn && form.ownership === 'owned' ? (
            <Field label={t('fleet.fields.fixedAsset')} hint={t('fleet.form.assetHint')}>
              <Select value={form.fixedAssetId} onValueChange={(v) => set('fixedAssetId', v)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>{t('fleet.form.none')}</SelectItem>
                  {freeAssets.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.code} — {a.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ) : null}
          {vansOn ? (
            <Field label={t('fleet.fields.vanWarehouse')} hint={t('fleet.form.vanHint')}>
              <Select value={form.warehouseId} onValueChange={(v) => set('warehouseId', v)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>{t('fleet.form.none')}</SelectItem>
                  {freeVans.map((w) => (
                    <SelectItem key={w.id} value={w.id}>
                      {w.name}
                      {w.repName ? ` — ${w.repName}` : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ) : null}
          <Field label={t('fleet.fields.acquisitionDate')}>
            <Input type="date" value={form.acquisitionDate} onChange={(e) => set('acquisitionDate', e.target.value)} />
          </Field>
          {!vehicle ? (
            <>
              <Field label={t('fleet.fields.odometerNow')}>
                <Input type="number" value={form.odometer} onChange={(e) => set('odometer', e.target.value)} />
              </Field>
              <Field label={t('fleet.fields.driver')}>
                <Select value={form.driverEmployeeId} onValueChange={(v) => set('driverEmployeeId', v)}>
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
              {form.driverEmployeeId === NONE ? (
                <Field label={t('fleet.drivers.name')}>
                  <Input value={form.driverName} onChange={(e) => set('driverName', e.target.value)} />
                </Field>
              ) : null}
            </>
          ) : null}
          <div className="sm:col-span-3">
            <Field label={t('fleet.fields.notes')}>
              <Textarea rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} />
            </Field>
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button onClick={submit} disabled={save.isPending}>
            {t('common.save')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function Field({ label, hint, required, children }: { label: string; hint?: string; required?: boolean; children: React.ReactNode }) {
  return (
    <div className="grid content-start gap-1.5">
      <Label>
        {label}
        {required ? <span className="text-destructive"> *</span> : null}
      </Label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
