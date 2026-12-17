import { Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type { RuleMode, SalesLimitsCheckDto } from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { AppSettingsRepository } from '../../../../shared/app-settings/app-settings.repository';
import { daysBetween } from '../../../../shared/app-settings/document-date';
import { canViewCosts } from '../../../../shared/auth/inventory-permissions';
import { salePriceFloors } from '../../../../shared/catalog/sale-price-floor-reader';
import { FeatureAvailabilityService } from '../../../../shared/plans/feature-availability.service';
import { FEATURE_KEYS } from '../../../../shared/plans/feature-catalog';
import { StockAvailabilityChecker } from '../../../../shared/catalog/stock-availability-checker';
import { localIsoDate } from '../../../../shared/time/local-date';
import { findPriceViolations, type PricedLine } from '../../domain/sales-limits';
import { distributeOrderTotalAcrossLines, type Discountable } from '../../domain/sales-order.entity';
import { BusinessRuleError } from '../errors';
import { deepestDiscountPercent } from './pos-rules';

/** Sell past the discount limit, below cost / the minimum price, return late (migration 0120). */
export const OVERRIDE_LIMITS_PERMISSION = 'sales.override_limits';

export interface LimitsDocument extends Discountable {
  schema: string;
  salesRepId: string | null;
  lines: (Discountable & { id: string; productVariantId: string; quantity: number; unitPrice: Money; unitFactor: number })[];
  /** A sales order being confirmed (migration 0173): checked against what its warehouse has available. */
  reservation?: { orderId: string; warehouseId: string | null };
}

/**
 * The settings hub's sales limits (phase 2) for one draft order / direct invoice:
 * - 'sales.maxDiscountPercent': deepest discount (line or document) — over it needs the override;
 * - 'sales.belowCostMode' / 'sales.belowMinPriceMode': allow / warn (the screen asks) / block
 *   (unless the user may override);
 * - 'sales.repRequired' (with the sales-reps switch on): no rep, no confirm — nobody overrides it;
 * - 'sales.stockReservationMode' (sales orders only, gaps #93 / #35): ordering more than the warehouse has available
 *   (on hand − about to leave − what other confirmed orders reserved) — allow / warn / block like the prices.
 * The same check feeds the editor (GET …/limits-check) and the confirm / post itself.
 */
@Injectable()
export class SalesLimitsService {
  constructor(
    private readonly settings: AppSettingsRepository,
    private readonly features: FeatureAvailabilityService,
    private readonly stock: StockAvailabilityChecker,
  ) {}

  async check(db: Kysely<TenantDatabase>, doc: LimitsDocument, permissions: readonly string[]): Promise<SalesLimitsCheckDto> {
    const s = await this.settings.getMany(db, [
      'sales.maxDiscountPercent',
      'sales.belowCostMode',
      'sales.belowMinPriceMode',
      'sales.repRequired',
      'sales.stockReservationMode',
    ]);
    const canOverride = permissions.includes(OVERRIDE_LIMITS_PERMISSION);
    const costMode = s['sales.belowCostMode'] as RuleMode;
    const minMode = s['sales.belowMinPriceMode'] as RuleMode;

    const discountPercent = doc.lines.length ? Math.round(deepestDiscountPercent(doc) * 100) / 100 : 0;
    const discountLimit = s['sales.maxDiscountPercent'];
    const discountExceeded = discountLimit !== null && discountPercent > discountLimit + 0.005;

    let violations: SalesLimitsCheckDto['violations'] = [];
    if (doc.lines.length && (costMode !== 'allow' || minMode !== 'allow')) {
      const nets = distributeOrderTotalAcrossLines(doc, doc.lines);
      const priced: PricedLine[] = doc.lines.map((line, i) => ({
        lineId: line.id,
        productVariantId: line.productVariantId,
        netMinor: nets[i]!.toMinorUnits(),
        currency: line.unitPrice.currency,
        baseQuantity: line.quantity * (line.unitFactor || 1),
      }));
      const floors = await salePriceFloors(db, priced.map((l) => l.productVariantId));
      const showCost = canViewCosts(permissions);
      violations = findPriceViolations(priced, floors, { cost: costMode !== 'allow', min: minMode !== 'allow' }).map((v) => ({
        lineId: v.lineId,
        productVariantId: v.productVariantId,
        productName: v.productName,
        kind: v.kind,
        unitNet: Money.fromMinorUnits(v.unitNetMinor, v.currency).toDecimalString(),
        floor: v.kind === 'below_min' || showCost ? Money.fromMinorUnits(v.floorMinor, v.currency).toDecimalString() : null,
        currency: v.currency,
      }));
    }
    const modeOf = (kind: 'below_cost' | 'below_min') => (kind === 'below_cost' ? costMode : minMode);

    const repMissing =
      s['sales.repRequired'] && !doc.salesRepId && (await this.features.isEnabled(db, doc.schema, FEATURE_KEYS.SALES_REPS));

    const stockMode: RuleMode = doc.reservation ? ((s['sales.stockReservationMode'] as RuleMode | undefined) ?? 'warn') : 'allow';
    const warehouseMissing = stockMode !== 'allow' && doc.lines.length > 0 && !doc.reservation?.warehouseId;
    const stockShortages =
      stockMode !== 'allow' && doc.reservation?.warehouseId ? await this.stockShortages(db, doc.reservation.warehouseId, doc.reservation.orderId, doc.lines) : [];
    const stockBlocked = stockMode === 'block' && (stockShortages.length > 0 || warehouseMissing);

    const hardBlocked = violations.some((v) => modeOf(v.kind) === 'block') || discountExceeded || stockBlocked;
    const stockIssues = stockShortages.length > 0 || warehouseMissing;
    return {
      discountPercent,
      discountLimit,
      discountExceeded,
      belowCostMode: costMode,
      belowMinPriceMode: minMode,
      violations,
      repMissing,
      stockReservationMode: stockMode,
      stockShortages,
      warehouseMissing,
      canOverride,
      needsConfirmation: violations.length > 0 || stockIssues || (hardBlocked && canOverride),
      blocked: repMissing || (hardBlocked && !canOverride),
    };
  }

  /** Throws the first rule that stops this user. */
  async assert(db: Kysely<TenantDatabase>, doc: LimitsDocument, permissions: readonly string[]): Promise<void> {
    const result = await this.check(db, doc, permissions);
    if (!result.blocked) return;
    if (result.repMissing) {
      throw new BusinessRuleError('A sales rep is required.', { code: 'SALES_LIMITS.REP_REQUIRED' });
    }
    if (result.discountExceeded) {
      throw new BusinessRuleError(`Discount ${result.discountPercent}% is above the limit of ${result.discountLimit}%.`, {
        code: 'SALES_LIMITS.DISCOUNT_ABOVE_LIMIT',
        params: { discount: result.discountPercent, limit: result.discountLimit ?? 0 },
      });
    }
    if (result.stockReservationMode === 'block' && result.warehouseMissing) {
      throw new BusinessRuleError('Pick the warehouse the order is delivered from: stock is reserved there.', {
        code: 'SALES_LIMITS.WAREHOUSE_REQUIRED',
      });
    }
    const v = result.violations.find((x) => (x.kind === 'below_cost' ? result.belowCostMode : result.belowMinPriceMode) === 'block');
    if (!v) {
      const shortage = result.stockShortages[0]!;
      throw new BusinessRuleError(`"${shortage.productName}": ${shortage.requested} ordered, ${shortage.available} available.`, {
        code: 'SALES_LIMITS.STOCK_NOT_AVAILABLE',
        params: {
          details: result.stockShortages.map((x) => `"${x.productName}": المطلوب ${x.requested}، المتاح ${x.available}`).join('؛ '),
        },
      });
    }
    throw new BusinessRuleError(`"${v.productName}" is priced ${v.unitNet} ${v.currency}, below its ${v.kind === 'below_cost' ? 'cost' : 'minimum price'}.`, {
      code: v.kind === 'below_cost' ? 'SALES_LIMITS.BELOW_COST' : 'SALES_LIMITS.BELOW_MIN_PRICE',
      params: { product: v.productName, price: v.unitNet, floor: v.floor ?? '', currency: v.currency },
    });
  }

  /** Items this order needs more of (base units) than its warehouse has available, other orders' reservations counted. */
  private async stockShortages(
    db: Kysely<TenantDatabase>,
    warehouseId: string,
    orderId: string,
    lines: LimitsDocument['lines'],
  ): Promise<SalesLimitsCheckDto['stockShortages']> {
    const need = new Map<string, number>();
    for (const line of lines) need.set(line.productVariantId, (need.get(line.productVariantId) ?? 0) + line.quantity * (line.unitFactor || 1));
    const availability = await this.stock.availability(db, warehouseId, [...need.keys()], { excludeOrderId: orderId });
    const short = [...need].filter(([id, quantity]) => {
      const entry = availability.get(id);
      return entry !== undefined && entry.available + 1e-6 < quantity;
    });
    if (short.length === 0) return [];
    const names = await db
      .selectFrom('product_variants')
      .innerJoin('products', 'products.id', 'product_variants.product_id')
      .select(['product_variants.id as id', 'products.name as name'])
      .where('product_variants.id', 'in', short.map(([id]) => id))
      .execute();
    const nameOf = new Map(names.map((row) => [row.id, row.name]));
    const round = (value: number) => Math.round(value * 10_000) / 10_000;
    return short.map(([id, quantity]) => {
      const entry = availability.get(id)!;
      return { productVariantId: id, productName: nameOf.get(id) ?? '', requested: round(quantity), available: entry.available, reserved: entry.reserved };
    });
  }

  /**
   * 'sales.returnWindowDays': goods delivered on `deliveredOn` may come back until that many days
   * later (null = any time). Holders of 'sales.override_limits' may accept a late return.
   */
  async assertReturnWindow(
    db: Kysely<TenantDatabase>,
    deliveredOn: string,
    returnDate: string | null,
    canOverride: boolean,
  ): Promise<void> {
    if (canOverride) return;
    const days = await this.settings.get(db, 'sales.returnWindowDays');
    if (days === null) return;
    const age = daysBetween(deliveredOn, returnDate ?? localIsoDate());
    if (age > days) {
      throw new BusinessRuleError(`The goods were delivered ${age} days ago; returns are accepted within ${days} days.`, {
        code: 'SALES_LIMITS.RETURN_WINDOW_PASSED',
        params: { age, days },
      });
    }
  }
}
