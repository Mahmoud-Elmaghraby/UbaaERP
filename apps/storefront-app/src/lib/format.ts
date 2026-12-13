import i18n from '../i18n/i18n';

/** Minor units (string) → "1,234.50 ج.م", exact (BigInt, never a float: CLAUDE.md §2.5). */
export function formatMoney(money: { amountMinorUnits: string; currency: string }): string {
  const minor = BigInt(money.amountMinorUnits);
  const sign = minor < 0n ? '-' : '';
  const abs = minor < 0n ? -minor : minor;
  const whole = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const key = `currency.${money.currency}`;
  const currency = i18n.exists(key) ? i18n.t(key) : money.currency;
  return `${sign}${whole}.${(abs % 100n).toString().padStart(2, '0')} ${currency}`;
}

/** dd/mm/yyyy hh:mm, Latin digits (as the ERP web shows dates). */
export function formatDateTime(value: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(value.getDate())}/${p(value.getMonth() + 1)}/${value.getFullYear()} ${p(value.getHours())}:${p(value.getMinutes())}`;
}

/** dd/mm hh:mm: short, for under the order tracker's steps. */
export function formatShortDate(value: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(value.getDate())}/${p(value.getMonth() + 1)} ${p(value.getHours())}:${p(value.getMinutes())}`;
}
