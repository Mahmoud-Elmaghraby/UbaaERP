import { allocateReturnLines, splitLotsOverPieces, type ReturnSourceLine } from './purchase-return.entity';

const source = (goodsReceiptLineId: string, goodsReceiptId: string, productVariantId: string, returnableBase: number): ReturnSourceLine => ({
  goodsReceiptLineId,
  goodsReceiptId,
  productVariantId,
  returnableBase,
});

describe('allocateReturnLines (gap #72: one item spread over the supplier\'s receipts, newest first)', () => {
  // Sources come newest receipt first.
  const sources = [source('l-new', 'r-new', 'A', 4), source('l-new-b', 'r-new', 'B', 10), source('l-old', 'r-old', 'A', 10)];

  it('takes the newest receipt first, then the older one', () => {
    const result = allocateReturnLines([{ productVariantId: 'A', baseQuantity: 7 }], sources);
    expect(result).toEqual({
      ok: true,
      allocations: [
        { requestIndex: 0, goodsReceiptLineId: 'l-new', goodsReceiptId: 'r-new', baseQuantity: 4 },
        { requestIndex: 0, goodsReceiptLineId: 'l-old', goodsReceiptId: 'r-old', baseQuantity: 3 },
      ],
    });
  });

  it('two lines of the same item share what is left', () => {
    const result = allocateReturnLines(
      [
        { productVariantId: 'A', baseQuantity: 5 },
        { productVariantId: 'A', baseQuantity: 6 },
      ],
      sources,
    );
    expect(result.ok && result.allocations.map((a) => [a.requestIndex, a.goodsReceiptLineId, a.baseQuantity])).toEqual([
      [0, 'l-new', 4],
      [0, 'l-old', 1],
      [1, 'l-old', 6],
    ]);
  });

  it('more than can still be returned is refused with what is available', () => {
    expect(allocateReturnLines([{ productVariantId: 'A', baseQuantity: 15 }], sources)).toEqual({
      ok: false,
      productVariantId: 'A',
      requestedBase: 15,
      availableBase: 14,
    });
    // An item the supplier never delivered from this warehouse.
    expect(allocateReturnLines([{ productVariantId: 'C', baseQuantity: 1 }], sources)).toMatchObject({ ok: false, availableBase: 0 });
  });

  it('a fully returned receipt line is skipped', () => {
    const result = allocateReturnLines([{ productVariantId: 'A', baseQuantity: 2 }], [source('l-done', 'r1', 'A', 0), source('l-old', 'r2', 'A', 5)]);
    expect(result.ok && result.allocations).toEqual([{ requestIndex: 0, goodsReceiptLineId: 'l-old', goodsReceiptId: 'r2', baseQuantity: 2 }]);
  });
});

describe('splitLotsOverPieces', () => {
  it('fills each piece from the lots in order', () => {
    expect(
      splitLotsOverPieces(
        [
          { lotNumber: 'L1', quantity: 3 },
          { lotNumber: 'L2', quantity: 4 },
        ],
        [4, 3],
      ),
    ).toEqual([
      [
        { lotNumber: 'L1', quantity: 3 },
        { lotNumber: 'L2', quantity: 1 },
      ],
      [{ lotNumber: 'L2', quantity: 3 }],
    ]);
  });

  it('no lots picked: every piece is left to Inventory', () => {
    expect(splitLotsOverPieces([], [2, 5])).toEqual([[], []]);
  });
});
