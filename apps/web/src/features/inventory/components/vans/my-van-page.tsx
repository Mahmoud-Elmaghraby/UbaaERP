import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { AlertTriangle, ArrowRight, ClipboardCheck, Plus, Truck } from 'lucide-react';
import type { ColumnDef } from '@tanstack/react-table';
import type {
  StockTransferDto,
  StockTransferStatusDto,
  StockTransferWithLinesDto,
  VanStockLevelDto,
} from '@erp-platform/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  Input,
  Label,
  PageHeader,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
  toast,
} from '@erp-platform/ui';

import {
  useCreateVanLoad,
  useDeleteVanLoad,
  useMyVan,
  useMyVanStock,
  useReceiveVanLoad,
  useUpdateVanLoad,
  useVanLoad,
  VAN_LOADS_KEY,
} from '../../api/vans/queries';
import { ServerDocumentList } from '../../../../components/list/server-document-list';
import { useWarehouseLocations, useWarehouses } from '../../api/warehouses/queries';
import { useVariantLookupMap } from '../../api/products/queries';
import { useInventorySettings } from '../../api/catalog/queries';
import { useTenantSettings } from '../../../settings/queries';
import {
  StockLinesEditor,
  newStockLine,
  parseStockQuantity,
  type StockLineDraft,
} from '../../../../components/document/stock-lines-editor';
import { variantDisplayName } from '../../../../components/product/variant-search';
import { ApiError } from '../../../../lib/api-client';
import { confirmDialog } from '../../../../components/feedback/confirm-dialog';
import { TRANSFER_STATUS_VARIANT } from '../../lib/document-status';
import { ReceiveDialog, TransferLinesView } from '../transfers/transfer-page';

export const MY_VAN_PATH = '/inventory/my-van';

/**
 * عربيتي (migration 0158): the rep's own van — what is on it, and his load requests. A request is a draft
 * transfer from the van's «load from» warehouse; the storekeeper dispatches it, the rep confirms receipt here.
 */
export function MyVanPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: van, isLoading } = useMyVan();
  const { data: stock, isLoading: stockLoading } = useMyVanStock(Boolean(van));
  const { data: locations } = useWarehouseLocations(van?.warehouseId);
  const { data: warehouses } = useWarehouses();
  const variants = useVariantLookupMap();
  const locationName = new Map((locations ?? []).map((location) => [location.id, location.name]));
  // Sellable first; the damaged / expired returns are on the van but not for sale (W6).
  const sellable = (stock ?? []).filter((level) => !level.damaged);
  const damaged = (stock ?? []).filter((level) => level.damaged);
  const warehouseName = new Map((warehouses ?? []).map((warehouse) => [warehouse.id, warehouse.name]));

  if (isLoading) return <Skeleton className="h-64 w-full" />;
  if (!van) {
    return (
      <div className="grid gap-6">
        <PageHeader title={t('vans.myVan.title')} />
        <EmptyState icon={<Truck />} title={t('vans.myVan.noVan')} description={t('vans.myVan.noVanHint')} />
      </div>
    );
  }

  return (
    <div className="grid gap-6">
      <PageHeader
        title={t('vans.myVan.titleWithName', { name: van.warehouseName })}
        description={
          van.loadFromWarehouseId
            ? t('vans.myVan.loadsFrom', { name: warehouseName.get(van.loadFromWarehouseId) ?? '—' })
            : t('vans.myVan.noSource')
        }
        actions={
          <>
            <Button variant="outline" onClick={() => navigate('/inventory/van-settlements')}>
              <ClipboardCheck />
              {t('vans.settlements.myVanLink')}
            </Button>
            <Button onClick={() => navigate(`${MY_VAN_PATH}/loads/new`)}>
              <Plus />
              {t('vans.loads.new')}
            </Button>
          </>
        }
      />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('vans.myVan.stock')}</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {stockLoading ? (
            <Skeleton className="m-4 h-24" />
          ) : (stock ?? []).length === 0 ? (
            <p className="p-6 text-sm text-muted-foreground">{t('vans.myVan.empty')}</p>
          ) : (
            <>
              {sellable.length === 0 ? (
                <p className="p-6 text-sm text-muted-foreground">{t('vans.myVan.noSellable')}</p>
              ) : (
                <VanStockTable rows={sellable} variants={variants} locationName={locationName} />
              )}
              {damaged.length > 0 ? (
                <div className="border-t">
                  <div className="flex items-start gap-2 bg-warning-soft px-4 py-3 text-sm text-warning">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <div className="grid gap-0.5">
                      <span className="font-semibold">{t('vans.myVan.damagedTitle')}</span>
                      <span className="text-xs">{t('vans.myVan.damagedHint')}</span>
                    </div>
                  </div>
                  <VanStockTable rows={damaged} variants={variants} locationName={locationName} muted />
                </div>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('vans.loads.title')}</CardTitle>
        </CardHeader>
        <CardContent>
          <VanLoadsList />
        </CardContent>
      </Card>
    </div>
  );
}

/** One block of the van's stock: item, location, quantity. `muted` for the rows that are not for sale. */
function VanStockTable({
  rows,
  variants,
  locationName,
  muted = false,
}: {
  rows: VanStockLevelDto[];
  variants: ReturnType<typeof useVariantLookupMap>;
  locationName: Map<string, string>;
  muted?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t('inventory.documents.item')}</TableHead>
          <TableHead>{t('vans.myVan.location')}</TableHead>
          <TableHead className="text-end">{t('vans.myVan.onHand')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((level) => {
          const variant = variants.get(level.productVariantId);
          return (
            <TableRow key={level.id} className={muted ? 'text-muted-foreground' : undefined}>
              <TableCell className={muted ? undefined : 'font-medium'}>{variant ? variantDisplayName(variant) : '—'}</TableCell>
              <TableCell className="text-muted-foreground">{locationName.get(level.locationId) ?? '—'}</TableCell>
              <TableCell className="text-end tabular-nums">
                {level.quantityOnHand} {variant?.unitOfMeasureSymbol ?? ''}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

type LoadTab = 'all' | StockTransferStatusDto;
const LOAD_TABS: readonly LoadTab[] = ['all', 'draft', 'in_transit', 'received', 'cancelled'];

/** The rep's load requests, server-paged (gap #59): the API returns only his own van's, in SQL. */
function VanLoadsList() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const columns = useMemo<ColumnDef<StockTransferDto>[]>(
    () => [
      { id: 'number', header: t('inventory.transfers.number'), cell: ({ row }) => <span className="font-medium tabular-nums">{row.original.transferNumber}</span> },
      { id: 'date', header: t('inventory.transfers.date'), cell: ({ row }) => <span className="tabular-nums">{row.original.transferDate}</span> },
      { id: 'from', header: t('inventory.transfers.from'), cell: ({ row }) => row.original.fromWarehouseName ?? '—' },
      {
        id: 'status',
        header: t('common.status'),
        cell: ({ row }) => (
          <Badge variant={TRANSFER_STATUS_VARIANT[row.original.status]} dot>
            {t(`vans.loads.statuses.${row.original.status}`)}
          </Badge>
        ),
      },
    ],
    [t],
  );
  return (
    <ServerDocumentList<StockTransferDto, LoadTab>
      embedded
      title={t('vans.loads.title')}
      path="/van-loads"
      queryKey={VAN_LOADS_KEY}
      tabs={LOAD_TABS}
      tabLabel={(tab) => (tab === 'all' ? t('common.all') : t(`vans.loads.statuses.${tab}`))}
      branches={false}
      columns={columns}
      searchPlaceholder={t('inventory.transfers.search')}
      onRowClick={(load) => navigate(`${MY_VAN_PATH}/loads/${load.id}`)}
      empty={{ icon: <Truck />, title: t('vans.loads.empty'), description: '' }}
      exportSpec={{
        fileName: 'van-loads',
        header: [t('inventory.transfers.number'), t('inventory.transfers.date'), t('inventory.transfers.from'), t('common.status')],
        row: (load) => [load.transferNumber, load.transferDate, load.fromWarehouseName ?? '', t(`vans.loads.statuses.${load.status}`)],
      }}
    />
  );
}

/** One load request: the rep writes / edits the draft, then confirms receipt once it was dispatched. */
export function VanLoadPage() {
  const { id } = useParams<{ id: string }>();
  const isNew = !id || id === 'new';
  const { data: load, isLoading } = useVanLoad(isNew ? undefined : id);
  if (!isNew && isLoading) return <Skeleton className="h-64 w-full" />;
  return <VanLoadEditor key={load?.id ?? 'new'} load={isNew ? null : (load ?? null)} />;
}

function toDraftLines(load: StockTransferWithLinesDto | null): StockLineDraft[] {
  if (!load || load.lines.length === 0) return [newStockLine()];
  return load.lines.map((line) =>
    newStockLine({
      productVariantId: line.productVariantId,
      unitOfMeasureId: line.unitOfMeasureId,
      quantity: String(line.quantity),
      lotNumber: line.lots.length === 1 ? line.lots[0]!.lotNumber : '',
      notes: line.notes ?? '',
    }),
  );
}

function VanLoadEditor({ load }: { load: StockTransferWithLinesDto | null }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: van } = useMyVan();
  const { data: warehouses } = useWarehouses();
  const { data: tenantSettings } = useTenantSettings();
  const { data: inventorySettings } = useInventorySettings();
  const variants = useVariantLookupMap();
  const currency = tenantSettings?.currencyCode ?? 'EGP';
  const status = load?.status ?? 'draft';
  const editable = status === 'draft';

  const [transferDate, setTransferDate] = useState(load?.transferDate ?? new Date().toLocaleDateString('en-CA'));
  const [notes, setNotes] = useState(load?.notes ?? '');
  const [lines, setLines] = useState<StockLineDraft[]>(() => toDraftLines(load));
  const [receiveOpen, setReceiveOpen] = useState(false);

  const create = useCreateVanLoad();
  const update = useUpdateVanLoad(load?.id ?? '');
  const receive = useReceiveVanLoad(load?.id ?? '');
  const remove = useDeleteVanLoad();
  const busy = create.isPending || update.isPending || receive.isPending || remove.isPending;
  const warehouseName = (warehouseId: string | null | undefined) =>
    warehouses?.find((warehouse) => warehouse.id === warehouseId)?.name ?? '—';
  const sourceId = load?.fromWarehouseId ?? van?.loadFromWarehouseId ?? null;

  async function run<T>(work: () => Promise<T>, success?: string): Promise<T | null> {
    try {
      const result = await work();
      if (success) toast.success(success);
      return result;
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('common.error'));
      return null;
    }
  }

  async function save() {
    const parsed = [];
    for (const line of lines.filter((candidate) => candidate.productVariantId)) {
      const quantity = parseStockQuantity(line.quantity);
      if (quantity === null) {
        toast.error(t('inventory.documents.invalidQuantity'));
        return;
      }
      parsed.push({
        productVariantId: line.productVariantId,
        quantity,
        unitOfMeasureId: line.unitOfMeasureId,
        lots: line.lotNumber.trim() ? [{ lotNumber: line.lotNumber.trim(), quantity }] : [],
        notes: line.notes.trim() || null,
      });
    }
    if (parsed.length === 0) {
      toast.error(t('inventory.documents.noLines'));
      return;
    }
    const input = { transferDate: transferDate || null, notes: notes.trim() || null, lines: parsed };
    const saved = await run(() => (load ? update.mutateAsync(input) : create.mutateAsync(input)), t('vans.loads.saved'));
    if (saved && !load) navigate(`${MY_VAN_PATH}/loads/${saved.id}`, { replace: true });
  }

  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="grid gap-1">
          <Link to={MY_VAN_PATH} className="flex items-center gap-1 text-sm text-muted-foreground">
            <ArrowRight className="size-4" />
            {t('documents.back')}
          </Link>
          <h1 className="flex items-center gap-3 text-2xl font-semibold">
            {load ? load.transferNumber : t('vans.loads.new')}
            {load ? (
              <Badge variant={TRANSFER_STATUS_VARIANT[status]} dot>
                {t(`vans.loads.statuses.${status}`)}
              </Badge>
            ) : null}
          </h1>
          <p className="text-sm text-muted-foreground">
            {warehouseName(sourceId)} ← {van?.warehouseName ?? warehouseName(load?.toWarehouseId)}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {editable ? (
            <Button onClick={save} disabled={busy || !sourceId}>
              {load ? t('common.save') : t('vans.loads.send')}
            </Button>
          ) : null}
          {load && editable ? (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={async () => {
                if (!(await confirmDialog(t('vans.loads.deleteConfirm'), { tone: 'danger' }))) return;
                if ((await run(() => remove.mutateAsync(load.id))) !== null) navigate(MY_VAN_PATH);
              }}
            >
              {t('common.delete')}
            </Button>
          ) : null}
          {load && status === 'in_transit' ? (
            <Button onClick={() => setReceiveOpen(true)} disabled={busy}>
              {t('vans.loads.receive')}
            </Button>
          ) : null}
        </div>
      </div>

      {!sourceId ? <p className="text-sm text-destructive">{t('vans.myVan.noSource')}</p> : null}
      {load && status === 'draft' ? <p className="text-sm text-muted-foreground">{t('vans.loads.waitingHint')}</p> : null}

      <Card>
        <CardContent className="grid gap-4 pt-6 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label>{t('inventory.transfers.date')}</Label>
            <Input type="date" value={transferDate} disabled={!editable} onChange={(e) => setTransferDate(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label>{t('documents.notes')}</Label>
            <Textarea rows={1} value={notes} disabled={!editable} onChange={(e) => setNotes(e.target.value)} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('inventory.documents.lines')}</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {editable ? (
            <StockLinesEditor lines={lines} onChange={setLines} currency={currency} scale={inventorySettings} />
          ) : load ? (
            <TransferLinesView transfer={load} variants={variants} />
          ) : null}
        </CardContent>
      </Card>

      {load && status === 'in_transit' ? (
        <ReceiveDialog
          transfer={load}
          open={receiveOpen}
          onOpenChange={setReceiveOpen}
          busy={busy}
          onReceive={async (body) => {
            if (await run(() => receive.mutateAsync(body), t('vans.loads.received'))) setReceiveOpen(false);
          }}
        />
      ) : null}
    </div>
  );
}
