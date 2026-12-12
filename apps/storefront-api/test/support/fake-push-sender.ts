import type { ExpoMessage, ExpoReceipt, ExpoTicket } from '../../src/modules/notifications/domain/expo-push';
import type { PushSender } from '../../src/modules/notifications/infrastructure/expo-push.client';

/** Records what would go to Expo; tests set how it answers. Never reaches the network. */
export class FakePushSender implements PushSender {
  sent: ExpoMessage[] = [];
  /** Per token: the ticket to answer with (default ok). */
  ticketFor = new Map<string, ExpoTicket>();
  receiptFor = new Map<string, ExpoReceipt>();
  failNext = 0;
  private n = 0;

  async send(messages: ExpoMessage[]): Promise<ExpoTicket[]> {
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error('expo push: HTTP 503 down');
    }
    this.sent.push(...messages);
    return messages.map((m) => this.ticketFor.get(m.to) ?? { status: 'ok', id: `ticket-${++this.n}` });
  }

  async receipts(ticketIds: string[]): Promise<Record<string, ExpoReceipt>> {
    return Object.fromEntries(ticketIds.flatMap((id) => (this.receiptFor.has(id) ? [[id, this.receiptFor.get(id)!]] : [])));
  }
}
