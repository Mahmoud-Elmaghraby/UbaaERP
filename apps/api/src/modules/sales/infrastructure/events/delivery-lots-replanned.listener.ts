import { Injectable } from '@nestjs/common';
import { OnOutboxEvent } from '../../../../shared/events/on-outbox-event.decorator';
import type { DomainEventPayload } from '../../../../shared/events/domain-event';
import { TenantConnectionManager } from '../../../../shared/tenancy/tenant-connection-manager';
import { DeliveriesService } from '../../application/services/deliveries.service';

interface DeliveryLotsReplannedMetadata {
  lines: { deliveryLineId: string; lots: { lotNumber: string; quantity: number }[] }[];
}

/**
 * Inventory applied a confirmed delivery from other lots than the FEFO lots written on it at confirm (one of them
 * was emptied in between): the delivery's lines take the lots that really left (Inventory never writes Sales rows).
 */
@Injectable()
export class DeliveryLotsReplannedListener {
  constructor(
    private readonly connections: TenantConnectionManager,
    private readonly deliveries: DeliveriesService,
  ) {}

  @OnOutboxEvent('inventory.delivery_lots.replanned')
  async handle(payload: DomainEventPayload): Promise<void> {
    const metadata = payload.metadata as unknown as DeliveryLotsReplannedMetadata | undefined;
    if (!metadata?.lines?.length) return;
    await this.deliveries.applyReplannedLots(this.connections.getClient(payload.schema), payload.entityId, metadata.lines);
  }
}
