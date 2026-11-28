import { Money } from '@erp-platform/shared-kernel';

/**
 * Line and document discounts, shared by sales orders (0062) and purchase orders / invoices (0151, gap #71).
 *
 * A line and its document each carry at most one discount: a percentage or a fixed amount (never both — the tables'
 * consistency CHECK). A line's net = its gross (unit price × quantity) less its own discount; the document discount
 * then applies to the sum of the lines' nets, and is spread back over the lines (largest remainder) so each line's
 * net — what taxes, stock cost and the ledger use — adds up to the document total to the minor unit.
 */
export type DiscountType = 'percentage' | 'fixed';

/** Shared shape of a document header and of one of its lines. */
export interface Discountable {
  discountType?: DiscountType | null;
  discountPercentage?: number | null;
  discountFixedAmount?: Money | null;
}

/** `amount` with at most one discount (percentage or fixed) applied; a fixed discount never exceeds the amount. */
export function applyDiscount(amount: Money, discount: Discountable): Money {
  if (!discount.discountType) return amount;

  if (discount.discountType === 'percentage') {
    if (discount.discountPercentage == null) {
      throw new Error('discountPercentage is required when discountType is "percentage".');
    }
    const discountAmount = amount.multiplyByQuantity(discount.discountPercentage / 100);
    return amount.subtract(discountAmount);
  }

  if (!discount.discountFixedAmount) {
    throw new Error('discountFixedAmount is required when discountType is "fixed".');
  }
  if (discount.discountFixedAmount.greaterThan(amount)) {
    throw new Error(
      `A fixed discount of ${discount.discountFixedAmount.toDecimalString()} cannot exceed the ` +
        `${amount.toDecimalString()} it discounts.`,
    );
  }
  return amount.subtract(discount.discountFixedAmount);
}

/** One line's net amount: gross (unitPrice × quantity) with that line's own discount, if any, applied. */
export function calculateLineNetAmount(line: { unitPrice: Money; quantity: number } & Discountable): Money {
  const gross = line.unitPrice.multiplyByQuantity(line.quantity);
  return applyDiscount(gross, line);
}

/** subtotal = Σ line nets (line discounts applied); total = subtotal with the document discount applied. */
export function calculateDocumentTotal(
  document: Discountable,
  lines: ({ unitPrice: Money; quantity: number } & Discountable)[],
): { subtotalAmount: Money; totalAmount: Money } {
  if (lines.length === 0) {
    throw new Error('Cannot compute a document total with zero lines.');
  }
  const subtotalAmount = lines.reduce(
    (total, line) => total.add(calculateLineNetAmount(line)),
    Money.zero(lines[0]!.unitPrice.currency),
  );
  const totalAmount = applyDiscount(subtotalAmount, document);
  return { subtotalAmount, totalAmount };
}

/**
 * Each line's share of the document total (both discount levels), in input order: round(lineNet × total ÷ subtotal)
 * by the largest-remainder method, ties broken by line order — the shares add up to the total exactly. With no
 * document discount every share is the line's own net.
 */
export function distributeDocumentTotalAcrossLines(
  document: Discountable,
  lines: ({ unitPrice: Money; quantity: number } & Discountable)[],
): Money[] {
  if (lines.length === 0) {
    throw new Error('Cannot distribute a document total with zero lines.');
  }
  const { subtotalAmount, totalAmount } = calculateDocumentTotal(document, lines);
  const currency = subtotalAmount.currency;
  const subtotalMinor = subtotalAmount.toMinorUnits();
  const totalMinor = totalAmount.toMinorUnits();

  if (subtotalMinor === 0n) {
    // Every line nets to zero — applyDiscount() never lets a discount push a total negative, so totalMinor is 0 too.
    return lines.map(() => Money.zero(currency));
  }

  const shares = lines.map((line) => {
    const lineNetMinor = calculateLineNetAmount(line).toMinorUnits();
    const product = lineNetMinor * totalMinor;
    return { floor: product / subtotalMinor, remainder: product % subtotalMinor };
  });

  let leftover = totalMinor - shares.reduce((sum, share) => sum + share.floor, 0n);

  const byRemainderDesc = shares
    .map((share, index) => ({ index, remainder: share.remainder }))
    .sort((a, b) => (b.remainder > a.remainder ? 1 : b.remainder < a.remainder ? -1 : a.index - b.index));

  const extra = new Array<bigint>(lines.length).fill(0n);
  for (const { index } of byRemainderDesc) {
    if (leftover <= 0n) break;
    extra[index] = 1n;
    leftover -= 1n;
  }

  return shares.map((share, i) => Money.fromMinorUnits(share.floor + extra[i]!, currency));
}

/** A discount as stored: type, percentage (NUMERIC text) and fixed amount (minor units text) → Discountable. */
export function discountFromRow(
  row: { discount_type: string | null; discount_percentage: string | null; discount_fixed_amount: string | null },
  currency: string | null,
): Discountable {
  return {
    discountType: (row.discount_type as DiscountType | null) ?? null,
    discountPercentage: row.discount_percentage === null ? null : Number(row.discount_percentage),
    discountFixedAmount:
      row.discount_fixed_amount === null || !currency ? null : Money.fromMinorUnits(BigInt(row.discount_fixed_amount), currency),
  };
}

/** Discountable → the three stored columns (NULLs when there is no discount). */
export function discountToRow(discount: Discountable): {
  discount_type: DiscountType | null;
  discount_percentage: string | null;
  discount_fixed_amount: string | null;
} {
  if (!discount.discountType) return { discount_type: null, discount_percentage: null, discount_fixed_amount: null };
  return discount.discountType === 'percentage'
    ? { discount_type: 'percentage', discount_percentage: String(discount.discountPercentage ?? 0), discount_fixed_amount: null }
    : {
        discount_type: 'fixed',
        discount_percentage: null,
        discount_fixed_amount: (discount.discountFixedAmount?.toMinorUnits() ?? 0n).toString(),
      };
}

export function noDiscount(): Discountable {
  return { discountType: null, discountPercentage: null, discountFixedAmount: null };
}

/** Whether a request carries any discount field (omitted altogether = take the order's). */
export function hasDiscountFields(value: Discountable): boolean {
  return value.discountType !== undefined || value.discountPercentage !== undefined || value.discountFixedAmount !== undefined;
}

/** A discount normalized: none = all null; a percentage or a fixed amount, never both. */
export function normalizeDiscount(value: Discountable): Discountable {
  if (!value.discountType) return noDiscount();
  return value.discountType === 'percentage'
    ? { discountType: 'percentage', discountPercentage: value.discountPercentage ?? 0, discountFixedAmount: null }
    : { discountType: 'fixed', discountPercentage: null, discountFixedAmount: value.discountFixedAmount ?? null };
}

/** An order's discount for `share` (0–1) of what it discounts: a percentage stays, a fixed amount in proportion. */
export function prorateDiscount(value: Discountable, share: number): Discountable {
  const normalized = normalizeDiscount(value);
  if (normalized.discountType !== 'fixed' || !normalized.discountFixedAmount) return normalized;
  return { ...normalized, discountFixedAmount: normalized.discountFixedAmount.multiplyByQuantity(Math.min(1, Math.max(0, share))) };
}
