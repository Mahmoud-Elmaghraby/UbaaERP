import { randomUUID } from 'node:crypto';
import { sql, type Kysely, type Selectable } from 'kysely';
import type { PurchaseReturnLinesTable, TenantDatabase } from '../../../../database/tenant/kysely-client';
import type {
  PurchaseReturnLineRepository,
  CreatePurchaseReturnLineRow,
  ReturnSourceFilter,
  ReturnSourceRow,
} from '../../application/ports/purchase-return-line.repository';
import type { PurchaseReturnLine, ReturnLot } from '../../domain/purchase-return.entity';

function toDomain(row: Selectable<PurchaseReturnLinesTable>): PurchaseReturnLine {
  return {
    id: row.id,
    purchaseReturnId: row.purchase_return_id,
    goodsReceiptLineId: row.goods_receipt_line_id,
    productVariantId: row.product_variant_id,
    quantityReturned: Number(row.quantity_returned),
    reason: row.reason,
    notes: row.notes,
    unitOfMeasureId: row.unit_of_measure_id,
    unitFactor: Number(row.unit_factor),
    createdAt: row.created_at,
    lots: Array.isArray(row.lots) ? (row.lots as ReturnLot[]) : [],
  };
}

export class KyselyPurchaseReturnLineRepository implements PurchaseReturnLineRepository {
  async listByPurchaseReturnId(db: Kysely<TenantDatabase>, purchaseReturnId: string): Promise<PurchaseReturnLine[]> {
    const rows = await db
      .selectFrom('purchase_return_lines')
      .selectAll()
      .where('purchase_return_id', '=', purchaseReturnId)
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    return rows.map(toDomain);
  }

  async create(
    db: Kysely<TenantDatabase>,
    purchaseReturnId: string,
    input: CreatePurchaseReturnLineRow,
  ): Promise<PurchaseReturnLine> {
    const row = await db
      .insertInto('purchase_return_lines')
      .values({
        id: randomUUID(),
        unit_of_measure_id: input.unitOfMeasureId ?? null,
        unit_factor: String(input.unitFactor ?? 1),
        purchase_return_id: purchaseReturnId,
        goods_receipt_line_id: input.goodsReceiptLineId,
        product_variant_id: input.productVariantId,
        quantity_returned: String(input.quantityReturned),
        reason: input.reason,
        notes: input.notes,
        lots: JSON.stringify(input.lots ?? []),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toDomain(row);
  }

  async listReturnSources(db: Kysely<TenantDatabase>, filter: ReturnSourceFilter): Promise<ReturnSourceRow[]> {
    if (filter.productVariantIds && filter.productVariantIds.length === 0) return [];
    const rows = await db
      .selectFrom('goods_receipt_lines as grl')
      .innerJoin('goods_receipts as gr', 'gr.id', 'grl.goods_receipt_id')
      .innerJoin('purchase_orders as po', 'po.id', 'gr.purchase_order_id')
      .select((eb) => [
        'grl.id as goods_receipt_line_id',
        'grl.goods_receipt_id as goods_receipt_id',
        'gr.receipt_number as receipt_number',
        'grl.product_variant_id as product_variant_id',
        sql<string>`grl.quantity_received * grl.unit_factor`.as('received_base'),
        eb
          .selectFrom('purchase_return_lines as prl')
          .innerJoin('purchase_returns as pr', 'pr.id', 'prl.purchase_return_id')
          .select(sql<string>`COALESCE(SUM(prl.quantity_returned * prl.unit_factor), 0)`.as('s'))
          .whereRef('prl.goods_receipt_line_id', '=', 'grl.id')
          .where('pr.status', '=', 'confirmed')
          .as('returned_base'),
      ])
      .where('gr.status', '=', 'confirmed')
      .where('po.supplier_id', '=', filter.supplierId)
      .where('gr.warehouse_id', '=', filter.warehouseId)
      .$if(filter.purchaseOrderId !== undefined, (q) => q.where('gr.purchase_order_id', '=', filter.purchaseOrderId!))
      .$if(filter.goodsReceiptId !== undefined, (q) => q.where('gr.id', '=', filter.goodsReceiptId!))
      .$if(filter.productVariantIds !== undefined, (q) => q.where('grl.product_variant_id', 'in', filter.productVariantIds!))
      .orderBy(sql`COALESCE(gr.received_date, gr.created_at::date)`, 'desc')
      .orderBy('gr.created_at', 'desc')
      .orderBy('grl.created_at')
      .orderBy('grl.id')
      .execute();
    return rows.map((row) => ({
      goodsReceiptLineId: row.goods_receipt_line_id,
      goodsReceiptId: row.goods_receipt_id,
      receiptNumber: row.receipt_number,
      productVariantId: row.product_variant_id,
      receivedBase: Number(row.received_base),
      returnedBase: Number(row.returned_base ?? 0),
    }));
  }

  async deleteByPurchaseReturnId(db: Kysely<TenantDatabase>, purchaseReturnId: string): Promise<void> {
    await db.deleteFrom('purchase_return_lines').where('purchase_return_id', '=', purchaseReturnId).execute();
  }

  async sumReturnedBaseQuantityByGoodsReceiptLineIds(
    db: Kysely<TenantDatabase>,
    goodsReceiptLineIds: string[],
  ): Promise<Record<string, number>> {
    if (goodsReceiptLineIds.length === 0) return {};

    const rows = await db
      .selectFrom('purchase_return_lines')
      .innerJoin('purchase_returns', 'purchase_returns.id', 'purchase_return_lines.purchase_return_id')
      .select((eb) => [
        'purchase_return_lines.goods_receipt_line_id as goods_receipt_line_id',
        eb.fn.sum<string>(sql`${sql.ref('purchase_return_lines.quantity_returned')} * ${sql.ref('purchase_return_lines.unit_factor')}`).as('total'),
      ])
      .where('purchase_returns.status', '=', 'confirmed')
      .where('purchase_return_lines.goods_receipt_line_id', 'in', goodsReceiptLineIds)
      .groupBy('purchase_return_lines.goods_receipt_line_id')
      .execute();

    const result: Record<string, number> = {};
    for (const row of rows) {
      result[row.goods_receipt_line_id] = Number(row.total);
    }
    return result;
  }
}
