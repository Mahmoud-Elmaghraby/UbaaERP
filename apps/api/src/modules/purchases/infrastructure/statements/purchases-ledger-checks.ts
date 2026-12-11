import { Injectable, type OnModuleInit } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { companyCurrency, LedgerCheckRegistry, sumPartyEntries, type LedgerCheckRow, type LedgerCheckSource } from '../../../../shared/integrity/ledger-checks';
import { SupplierLedgerSource } from './supplier-ledger.source';

/**
 * Supplier balances (→ Suppliers account), our cheques not yet cleared (→ أوراق الدفع) and (A7) goods
 * received not invoiced (→ GRNI) for the integrity check.
 */
@Injectable()
export class PurchasesLedgerChecks implements LedgerCheckSource, OnModuleInit {
  constructor(
    private readonly registry: LedgerCheckRegistry,
    private readonly suppliers: SupplierLedgerSource,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async listChecks(db: Kysely<TenantDatabase>): Promise<LedgerCheckRow[]> {
    const currency = await companyCurrency(db);
    const balances = sumPartyEntries(await this.suppliers.listEntries(db, null), currency);
    // An endorsed customer cheque never passes through أوراق الدفع.
    const cheques = await db
      .selectFrom('supplier_payments')
      .select(['amount_amount', 'amount_currency'])
      .where('status', '=', 'posted')
      .where('payment_method', '=', 'check')
      .where('cheque_status', '=', 'issued')
      .where('endorsed_cheque_id', 'is', null)
      .execute();
    const issued = cheques.filter((c) => c.amount_currency === currency).reduce((sum, c) => sum + BigInt(c.amount_amount), 0n);
    const grni = await this.goodsReceivedNotInvoiced(db, currency);
    return [
      grni,
      {
        key: 'suppliers',
        account: { setting: 'accountsPayableAccountId' },
        side: 'credit',
        subledgerMinor: balances.totalMinor,
        foreignExcluded: balances.foreignExcluded,
        includesJournalLines: true,
        lineColumn: 'supplier_id',
        link: '/purchases/payables',
      },
      {
        key: 'notes_payable',
        account: { setting: 'notesPayableAccountId' },
        side: 'credit',
        subledgerMinor: issued,
        foreignExcluded: cheques.length - cheques.filter((c) => c.amount_currency === currency).length,
        includesJournalLines: true,
        lineColumn: null,
        link: '/treasury/cheques?tab=issued',
      },
    ];
  }

  /**
   * A7: what GRNI should hold, per order line of a stock item — received (net of returns) against
   * invoiced (net of debit notes). Goods received and not invoiced: a credit at the receipts' cost;
   * invoiced before they arrived: a debit at the invoice value. Lines in another currency are left out.
   */
  private async goodsReceivedNotInvoiced(db: Kysely<TenantDatabase>, currency: string): Promise<LedgerCheckRow> {
    const lines = await sql<GrniLineRow>`
      WITH received AS (
        SELECT g.purchase_order_line_id AS line_id,
               SUM(g.quantity_received * g.unit_factor) AS qty,
               SUM(ROUND(g.quantity_received * g.unit_cost_amount)) AS value,
               BOOL_AND(g.unit_cost_currency = ${currency}) AS local
          FROM goods_receipt_lines g JOIN goods_receipts r ON r.id = g.goods_receipt_id
         WHERE r.status = 'confirmed'
         GROUP BY g.purchase_order_line_id
      ), returned AS (
        SELECT g.purchase_order_line_id AS line_id,
               SUM(l.quantity_returned * l.unit_factor) AS qty,
               SUM(ROUND(l.quantity_returned * l.unit_factor / g.unit_factor * g.unit_cost_amount)) AS value
          FROM purchase_return_lines l
          JOIN purchase_returns r ON r.id = l.purchase_return_id
          JOIN goods_receipt_lines g ON g.id = l.goods_receipt_line_id
         WHERE r.status = 'confirmed'
         GROUP BY g.purchase_order_line_id
      ), invoiced AS (
        SELECT l.purchase_order_line_id AS line_id,
               SUM(l.quantity_invoiced * l.unit_factor) AS qty,
               SUM(COALESCE(l.net_amount, ROUND(l.quantity_invoiced * l.unit_price_amount))) AS value,
               BOOL_AND(l.unit_price_currency = ${currency}) AS local
          FROM purchase_invoice_lines l JOIN purchase_invoices i ON i.id = l.purchase_invoice_id
         WHERE i.status = 'posted'
         GROUP BY l.purchase_order_line_id
      ), debited AS (
        SELECT l.purchase_order_line_id AS line_id, SUM(l.base_quantity) AS qty, SUM(l.net_amount) AS value
          FROM purchase_debit_note_lines l
         GROUP BY l.purchase_order_line_id
      ), lines AS (
        SELECT line_id FROM received UNION SELECT line_id FROM invoiced
      )
      SELECT COALESCE(rc.qty, 0) - COALESCE(rt.qty, 0) AS received_qty,
             COALESCE(rc.value, 0) - COALESCE(rt.value, 0) AS received_value,
             COALESCE(iv.qty, 0) - COALESCE(db.qty, 0) AS invoiced_qty,
             COALESCE(iv.value, 0) - COALESCE(db.value, 0) AS invoiced_value,
             COALESCE(rc.local, TRUE) AND COALESCE(iv.local, TRUE) AS local
        FROM lines x
        JOIN purchase_order_lines ol ON ol.id = x.line_id
        JOIN product_variants v ON v.id = ol.product_variant_id
        JOIN products p ON p.id = v.product_id
        LEFT JOIN received rc ON rc.line_id = x.line_id
        LEFT JOIN returned rt ON rt.line_id = x.line_id
        LEFT JOIN invoiced iv ON iv.line_id = x.line_id
        LEFT JOIN debited db ON db.line_id = x.line_id
       WHERE p.item_type <> 'service'
    `.execute(db);
    const local = lines.rows.filter((line) => line.local);
    return {
      key: 'grni',
      account: { setting: 'grniAccountId' },
      side: 'credit',
      subledgerMinor: local.reduce((sum, line) => sum + grniOfLine(line), 0n),
      foreignExcluded: lines.rows.length - local.length,
      includesJournalLines: false,
      lineColumn: null,
      link: '/purchases/purchase-orders',
    };
  }
}

interface GrniLineRow {
  received_qty: string;
  received_value: string;
  invoiced_qty: string;
  invoiced_value: string;
  local: boolean;
}

/** Quantities to 4 decimals as integers, so the shares below stay exact. */
const scaled = (quantity: string): bigint => BigInt(Math.round(Number(quantity) * 10_000));

/** value × part / whole, rounded half away from zero (the same rule as Money shares). */
function share(value: bigint, part: bigint, whole: bigint): bigint {
  if (whole === 0n) return 0n;
  const product = value * part;
  const quotient = product / whole;
  const remainder = product % whole;
  const twice = (remainder < 0n ? -remainder : remainder) * 2n;
  if (twice < (whole < 0n ? -whole : whole)) return quotient;
  return product < 0n !== whole < 0n ? quotient - 1n : quotient + 1n;
}

/**
 * One order line's GRNI balance (credit = positive). Received more than invoiced: the receipts'
 * value of the units not billed yet. Invoiced more than received: the invoices' value of the units
 * not arrived yet, as a debit.
 */
export function grniOfLine(line: Omit<GrniLineRow, 'local'>): bigint {
  const received = scaled(line.received_qty);
  const invoiced = scaled(line.invoiced_qty);
  if (received >= invoiced) return share(BigInt(line.received_value), received - invoiced, received);
  return -share(BigInt(line.invoiced_value), invoiced - received, invoiced);
}
