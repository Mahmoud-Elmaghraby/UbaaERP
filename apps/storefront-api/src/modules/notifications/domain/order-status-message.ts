import type { SfOrderStatus } from '@erp-platform/contracts';

/**
 * What the customer's phone shows when their order moves (tier A3). The app's UI language is Arabic only today
 * (CLAUDE.md §9.1); the texts sit in one table so another language is one more table. Pure.
 */
const AR: Record<Exclude<SfOrderStatus, 'submitted'>, string> = {
  received: 'طلبك وصل للمحل وهيراجعه.',
  accepted: 'المحل أكّد طلبك وبيجهّزه.',
  partially_delivered: 'اتسلّم جزء من طلبك.',
  delivered: 'طلبك اتسلّم.',
  invoiced: 'اتعملت فاتورة لطلبك. تقدر تشوفها من صفحة الطلب.',
  cancelled: 'طلبك اتلغى.',
  rejected: 'المحل رفض طلبك. كلّمهم لو محتاج تعرف السبب.',
};

/** Whether a status is worth a notification: `submitted` is the customer's own action. */
export const notifies = (status: SfOrderStatus): status is Exclude<SfOrderStatus, 'submitted'> => status !== 'submitted';

export function orderStatusMessage(orderNumber: string, status: Exclude<SfOrderStatus, 'submitted'>): { title: string; body: string } {
  return { title: `طلب ${orderNumber}`, body: AR[status] };
}

/** A notification that could not go out within this long is dropped: "your order was received" two days late misleads. */
export const NOTIFICATION_MAX_AGE_MS = 6 * 60 * 60 * 1000;
export const MAX_NOTIFY_ATTEMPTS = 8;

/** 15 s, 30 s, 1 min … capped at 15 min. */
export const notifyBackoffMs = (attempts: number): number => Math.min(15 * 60_000, 15_000 * 2 ** Math.max(0, attempts - 1));
