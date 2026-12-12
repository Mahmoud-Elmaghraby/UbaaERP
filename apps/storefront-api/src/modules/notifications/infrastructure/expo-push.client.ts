import { Inject, Injectable } from '@nestjs/common';
import type { StorefrontEnv } from '../../../config/env';
import { STOREFRONT_ENV } from '../../../config/env.provider';
import type { ExpoMessage, ExpoReceipt, ExpoTicket } from '../domain/expo-push';

/** Sends to a push service; swapped for a recorder in tests. */
export interface PushSender {
  /** One ticket per message, in the same order. Throws when the whole request failed (worth a retry). */
  send(messages: ExpoMessage[]): Promise<ExpoTicket[]>;
  /** Receipts by ticket id; ids Expo does not know yet are missing from the result. */
  receipts(ticketIds: string[]): Promise<Record<string, ExpoReceipt>>;
}

export const PUSH_SENDER = Symbol('PUSH_SENDER');

/** Expo Push over plain HTTPS (no SDK dependency): the provider the owner chose for tier A3. */
@Injectable()
export class ExpoPushClient implements PushSender {
  constructor(@Inject(STOREFRONT_ENV) private readonly env: StorefrontEnv) {}

  async send(messages: ExpoMessage[]): Promise<ExpoTicket[]> {
    const body = await this.post<{ data?: ExpoTicket[] }>('/send', messages);
    if (!Array.isArray(body.data) || body.data.length !== messages.length) throw new Error('expo push: unexpected send response');
    return body.data;
  }

  async receipts(ticketIds: string[]): Promise<Record<string, ExpoReceipt>> {
    const body = await this.post<{ data?: Record<string, ExpoReceipt> }>('/getReceipts', { ids: ticketIds });
    return body.data ?? {};
  }

  private async post<T>(path: string, payload: unknown): Promise<T> {
    const headers: Record<string, string> = { accept: 'application/json', 'accept-encoding': 'gzip, deflate', 'content-type': 'application/json' };
    if (this.env.STOREFRONT_EXPO_ACCESS_TOKEN) headers.authorization = `Bearer ${this.env.STOREFRONT_EXPO_ACCESS_TOKEN}`;
    const res = await fetch(`${this.env.STOREFRONT_EXPO_PUSH_URL}${path}`, { method: 'POST', headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`expo push: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
    return (await res.json()) as T;
  }
}
