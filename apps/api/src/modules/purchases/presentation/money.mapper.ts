import { Money } from '@erp-platform/shared-kernel';
import type { MoneyDto } from '@erp-platform/contracts';

export function moneyToDto(money: Money): MoneyDto {
  return { amountMinorUnits: money.toMinorUnits().toString(), currency: money.currency };
}

export function moneyFromDto(dto: MoneyDto): Money {
  return Money.fromMinorUnits(BigInt(dto.amountMinorUnits), dto.currency);
}

/** A discount from the request: the fixed amount becomes Money (gap #71). */
export function discountFromDto<T extends { discountFixedAmount?: MoneyDto | null }>(
  dto: T,
): Omit<T, 'discountFixedAmount'> & { discountFixedAmount?: Money | null } {
  return { ...dto, discountFixedAmount: dto.discountFixedAmount ? moneyFromDto(dto.discountFixedAmount) : dto.discountFixedAmount };
}

/** A discount for the response: the fixed amount as a MoneyDto. */
export function discountToDto<T extends { discountFixedAmount?: Money | null }>(
  value: T,
): Omit<T, 'discountFixedAmount'> & { discountFixedAmount: MoneyDto | null } {
  return { ...value, discountFixedAmount: value.discountFixedAmount ? moneyToDto(value.discountFixedAmount) : null };
}
