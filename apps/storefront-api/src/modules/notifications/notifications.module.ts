import { Module } from '@nestjs/common';
import { NotificationDispatchService } from './application/notification-dispatch.service';
import { NotificationsWorker } from './application/notifications.worker';
import { PushTokensService } from './application/push-tokens.service';
import { ExpoPushClient, PUSH_SENDER } from './infrastructure/expo-push.client';
import { PushTokenController } from './presentation/push-token.controller';

/**
 * Order-status push notifications through Expo Push (tier A3): the phone's token per session, the outbox the status
 * writer fills (notification-outbox.ts), and the worker that sends it.
 */
@Module({
  controllers: [PushTokenController],
  providers: [PushTokensService, NotificationDispatchService, NotificationsWorker, { provide: PUSH_SENDER, useClass: ExpoPushClient }],
  exports: [NotificationDispatchService],
})
export class NotificationsModule {}
