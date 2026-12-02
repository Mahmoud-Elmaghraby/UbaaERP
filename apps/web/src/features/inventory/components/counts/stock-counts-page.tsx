import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ClipboardList, Plus } from 'lucide-react';
import type { ColumnDef } from '@tanstack/react-table';
import type { StockCountDto, StockCountKindDto, StockCountStatusDto } from '@erp-platform/contracts';
import {
  Badge,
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
  Tabs,
  TabsList,
  TabsTrigger,
  Textarea,
  toast,
} from '@erp-platform/ui';

import { STOCK_COUNTS_KEY, useCreateStockCount } from '../../api/stock-counts/queries';
import { useWarehouses } from '../../api/warehouses/queries';
import { ServerDocumentList } from '../../../../components/list/server-document-list';
import { SelectFilter } from '../../../../components/list/select-filter';
import { ApiError } from '../../../../lib/api-client';
import { COUNT_STATUS_VARIANT, COUNTS_PATH } from './count-status';

type CountTab = 'all' | StockCountStatusDto;
const TABS: readonly CountTab[] = ['all', 'draft', 'posted', 'cancelled'];
const FILTER_KEYS = ['kind', 'warehouse'] as const;

/** The count date, else the day it was created. */
function countDate(count: StockCountDto): string {
  return count.countDate ?? new Date(count.createdAt).toLocaleDateString('en-CA');
}

/**
 * الجرد ورصيد أول المدة — both kinds, one switch; server-paged (gap #59): status tabs with counts, warehouse / date /
 * branch filters (the warehouse's branch), search by number / warehouse / notes, Excel export. A row opens the count.
 */
export function StockCountsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const kind: StockCountKindDto = params.get('kind') === 'opening' ? 'opening' : 'stocktake';
  const { data: warehouses } = useWarehouses();
  const warehouseName = useMemo(() => new Map((warehouses ?? []).map((warehouse) => [warehouse.id, warehouse.name])), [warehouses]);
  const [createOpen, setCreateOpen] = useState(false);

  const columns = useMemo<ColumnDef<StockCountDto>[]>(
    () => [
      {
        id: 'number',
        header: t('inventory.counts.number'),
        cell: ({ row }) => (
          <Link className="font-medium text-primary hover:underline" to={`${COUNTS_PATH}/${row.original.id}`} onClick={(e) => e.stopPropagation()}>
            {row.original.countNumber}
          </Link>
        ),
      },
      { id: 'warehouse', header: t('documents.warehouse'), cell: ({ row }) => warehouseName.get(row.original.warehouseId) ?? '—' },
      {
        id: 'date',
        header: t('inventory.counts.date'),
        cell: ({ row }) => <span className="tabular-nums">{countDate(row.original)}</span>,
      },
      {
        id: 'status',
        header: t('inventory.counts.status'),
        cell: ({ row }) => (
          <Badge variant={COUNT_STATUS_VARIANT[row.original.status]} dot>
            {t(`inventory.counts.statuses.${row.original.status}`)}
          </Badge>
        ),
      },
      {
        id: 'notes',
        header: t('documents.notes'),
        cell: ({ row }) => <span className="block max-w-64 truncate text-muted-foreground">{row.original.notes ?? ''}</span>,
      },
    ],
    [t, warehouseName],
  );

  const newButton = (
    <Button onClick={() => setCreateOpen(true)}>
      <Plus />
      {kind === 'opening' ? t('inventory.counts.newOpening') : t('inventory.counts.newStocktake')}
    </Button>
  );

  return (
    <>
      <ServerDocumentList<StockCountDto, CountTab>
        title={t('inventory.counts.title')}
        description={t('inventory.counts.description')}
        newButton={newButton}
        path="/stock-counts"
        queryKey={STOCK_COUNTS_KEY}
        tabs={TABS}
        tabLabel={(tab) => (tab === 'all' ? t('common.all') : t(`inventory.counts.statuses.${tab}`))}
        baseQuery={{ kind }}
        branchColumn={false}
        extraFilterKeys={FILTER_KEYS}
        extraQuery={(query) => ({ warehouseId: query.get('warehouse') ?? undefined })}
        toolbarExtra={({ params: query, update }) => (
          <>
            <Tabs value={kind} onValueChange={(value) => update({ kind: value === 'opening' ? 'opening' : null, status: null })}>
              <TabsList>
                <TabsTrigger value="stocktake">{t('inventory.counts.kinds.stocktake')}</TabsTrigger>
                <TabsTrigger value="opening">{t('inventory.counts.kinds.opening')}</TabsTrigger>
              </TabsList>
            </Tabs>
            <SelectFilter
              value={query.get('warehouse')}
              onChange={(warehouse) => update({ warehouse })}
              options={warehouses ?? []}
              allLabel={t('inventory.documents.allWarehouses')}
              label={t('documents.warehouse')}
            />
          </>
        )}
        columns={columns}
        searchPlaceholder={t('inventory.counts.search')}
        onRowClick={(count) => navigate(`${COUNTS_PATH}/${count.id}`)}
        empty={{
          icon: <ClipboardList />,
          title: kind === 'opening' ? t('inventory.counts.emptyOpening') : t('inventory.counts.emptyStocktake'),
          description: kind === 'opening' ? t('inventory.counts.openingHint') : t('inventory.counts.stocktakeHint'),
        }}
        exportSpec={{
          fileName: kind === 'opening' ? 'opening-balances' : 'stock-counts',
          header: [
            t('inventory.counts.number'),
            t('documents.warehouse'),
            t('inventory.counts.date'),
            t('inventory.counts.status'),
            t('documents.notes'),
          ],
          row: (count) => [
            count.countNumber,
            warehouseName.get(count.warehouseId) ?? '',
            countDate(count),
            t(`inventory.counts.statuses.${count.status}`),
            count.notes ?? '',
          ],
        }}
      />
      <CreateCountDialog kind={kind} open={createOpen} onOpenChange={setCreateOpen} />
    </>
  );
}

function CreateCountDialog({
  kind,
  open,
  onOpenChange,
}: {
  kind: StockCountKindDto;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: warehouses } = useWarehouses();
  const create = useCreateStockCount();
  const [warehouseId, setWarehouseId] = useState('');
  const [countDate, setCountDate] = useState(() => new Date().toLocaleDateString('en-CA'));
  const [notes, setNotes] = useState('');
  const selectedWarehouse = warehouseId || warehouses?.[0]?.id || '';

  async function submit() {
    if (!selectedWarehouse) return;
    try {
      const created = await create.mutateAsync({
        kind,
        warehouseId: selectedWarehouse,
        countDate: countDate || null,
        notes: notes.trim() || null,
      });
      onOpenChange(false);
      navigate(`${COUNTS_PATH}/${created.id}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('inventory.counts.createError'));
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {kind === 'opening' ? t('inventory.counts.newOpening') : t('inventory.counts.newStocktake')}
          </DialogTitle>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-1.5">
            <Label>{t('documents.warehouse')}</Label>
            <Select value={selectedWarehouse} onValueChange={setWarehouseId}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(warehouses ?? []).map((warehouse) => (
                  <SelectItem key={warehouse.id} value={warehouse.id}>
                    {warehouse.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label>{t('inventory.counts.date')}</Label>
            <Input type="date" value={countDate} onChange={(e) => setCountDate(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label>{t('documents.notes')}</Label>
            <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          <p className="text-xs text-muted-foreground">
            {kind === 'opening' ? t('inventory.counts.openingHint') : t('inventory.counts.stocktakeHint')}
          </p>
          <Button onClick={submit} disabled={!selectedWarehouse || create.isPending}>
            {t('inventory.counts.create')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
