import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ColumnDef } from '@tanstack/react-table';
import type { ProductDto } from '@erp-platform/contracts';
import { Badge, Button, Can, Combobox } from '@erp-platform/ui';
import { Package, Plus, Upload } from 'lucide-react';

import { useUnitsOfMeasure } from '../../api/units-of-measure/queries';
import { useCategoryOptions } from '../../api/catalog/queries';
import { Amount, AMOUNT_CELL } from '../../../../components/amount';
import { ServerDocumentList } from '../../../../components/list/server-document-list';
import { ProductThumb } from '../../../../components/product/product-thumb';
import { minorUnitsToDecimalString } from '../../../../lib/money';
import { INV } from '../../../../lib/permissions';
import { PRODUCTS_PATH } from './product-paths';

const STATUS_TABS = ['all', 'active', 'inactive'] as const;
type StatusTab = (typeof STATUS_TABS)[number];
const EXTRA_FILTER_KEYS = ['category'] as const;

/**
 * الأصناف — server-paged (gap #59): by name, 50 a page, active / inactive tabs with counts, a category filter (its
 * sub-categories included), search by code, name, SKU or barcode, Excel export. A row opens the item's page.
 */
export function ProductsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: units } = useUnitsOfMeasure();
  const { options: categoryOptions } = useCategoryOptions();

  const unitName = useMemo(() => new Map((units ?? []).map((u) => [u.id, u.name])), [units]);
  const categoryPath = useMemo(() => new Map(categoryOptions.map((option) => [option.id, option.path])), [categoryOptions]);

  const columns = useMemo<ColumnDef<ProductDto>[]>(
    () => [
      {
        accessorKey: 'code',
        header: t('inventory.products.code'),
        cell: ({ row }) => <span className="tabular-nums text-muted-foreground" dir="ltr">{row.original.code}</span>,
      },
      {
        accessorKey: 'name',
        header: t('inventory.products.name'),
        cell: ({ row }) => (
          <span className="flex items-center gap-2">
            <ProductThumb url={row.original.imageUrl} name={row.original.name} />
            <span className="font-medium">{row.original.name}</span>
            {row.original.itemType === 'service' ? <Badge variant="info">{t('inventory.products.itemTypeService')}</Badge> : null}
          </span>
        ),
      },
      {
        id: 'category',
        header: t('inventory.products.category'),
        cell: ({ row }) =>
          row.original.categoryId && categoryPath.get(row.original.categoryId) ? (
            categoryPath.get(row.original.categoryId)
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      { id: 'unit', header: t('inventory.products.unit'), cell: ({ row }) => unitName.get(row.original.unitOfMeasureId) ?? '—' },
      {
        id: 'purchasePrice',
        header: () => <div className="text-end">{t('inventory.products.purchasePriceShort')}</div>,
        cell: ({ row }) => (
          <div className={AMOUNT_CELL}>
            <Amount value={row.original.purchasePrice?.amountMinorUnits} hideCurrency />
          </div>
        ),
      },
      {
        id: 'salePrice',
        header: () => <div className="text-end">{t('inventory.products.salePriceShort')}</div>,
        cell: ({ row }) => (
          <div className={AMOUNT_CELL}>
            <Amount value={row.original.salePrice?.amountMinorUnits} hideCurrency />
          </div>
        ),
      },
      {
        id: 'isActive',
        header: t('common.status'),
        cell: ({ row }) => (
          <Badge variant={row.original.isActive ? 'success' : 'neutral'} dot>
            {row.original.isActive ? t('common.active') : t('common.inactive')}
          </Badge>
        ),
      },
    ],
    [t, unitName, categoryPath],
  );

  const newButton = (
    <Can permission={INV.productsManage}>
      <Button asChild>
        <Link to={`${PRODUCTS_PATH}/new`}>
          <Plus className="me-1 h-4 w-4" />
          {t('inventory.products.newProduct')}
        </Link>
      </Button>
    </Can>
  );

  return (
    <ServerDocumentList<ProductDto, StatusTab>
      title={t('inventory.tabs.products')}
      description={t('inventory.products.subtitle')}
      newButton={newButton}
      headerActions={
        <Can permission={INV.productsManage}>
          <Button variant="outline" asChild>
            <Link to="/inventory/import">
              <Upload className="me-1 h-4 w-4" />
              {t('inventory.products.import')}
            </Link>
          </Button>
        </Can>
      }
      path="/products"
      queryKey={['products']}
      tabs={STATUS_TABS}
      tabLabel={(tab) => (tab === 'all' ? t('common.all') : tab === 'active' ? t('common.active') : t('common.inactive'))}
      branches={false}
      dates={false}
      extraFilterKeys={EXTRA_FILTER_KEYS}
      extraQuery={(params) => ({ categoryId: params.get('category') ?? undefined })}
      toolbarExtra={({ params, update }) => (
        <div className="flex items-center gap-2">
          <div className="w-64">
            <Combobox
              items={categoryOptions}
              value={params.get('category')}
              onValueChange={(id) => update({ category: id })}
              getValue={(option) => option.id}
              getLabel={(option) => option.path}
              placeholder={t('inventory.products.allCategories')}
              searchPlaceholder={t('common.search')}
              emptyText={t('common.noResults')}
              className="h-9"
            />
          </div>
          {params.get('category') ? (
            <Button variant="ghost" size="sm" onClick={() => update({ category: null })}>
              {t('inventory.stock.clearFilters')}
            </Button>
          ) : null}
        </div>
      )}
      columns={columns}
      searchPlaceholder={t('inventory.products.search')}
      onRowClick={(product) => navigate(`${PRODUCTS_PATH}/${product.id}`)}
      empty={{ icon: <Package />, title: t('inventory.tabs.products'), description: t('inventory.products.subtitle') }}
      exportSpec={{
        fileName: 'products',
        header: [
          t('inventory.products.code'),
          t('inventory.products.name'),
          t('inventory.products.category'),
          t('inventory.products.unit'),
          t('inventory.products.purchasePriceShort'),
          t('inventory.products.salePriceShort'),
          t('common.status'),
        ],
        row: (row) => [
          row.code,
          row.name,
          row.categoryId ? (categoryPath.get(row.categoryId) ?? '') : '',
          unitName.get(row.unitOfMeasureId) ?? '',
          row.purchasePrice ? Number(minorUnitsToDecimalString(row.purchasePrice.amountMinorUnits)) : null,
          row.salePrice ? Number(minorUnitsToDecimalString(row.salePrice.amountMinorUnits)) : null,
          row.isActive ? t('common.active') : t('common.inactive'),
        ],
      }}
    />
  );
}
