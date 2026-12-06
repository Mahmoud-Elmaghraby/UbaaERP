import type { EventEmitter2 } from '@nestjs/event-emitter';
import { OutboxDispatcherService } from './outbox-dispatcher.service';
import type { OutboxEventRepository } from '../ports/outbox-event.repository';
import type { TenantConnectionManager } from '../../../tenancy/tenant-connection-manager';
import type { PrismaService } from '../../../database/prisma.service';

/** The dispatcher drains a backed-up tenant within one tick, batch after batch, but within a time budget. */
describe('OutboxDispatcherService', () => {
  const event = (n: number) => ({
    id: `e${n}`,
    eventType: 'sales.sales_invoice.posted',
    attempts: 0,
    payload: { schema: 't1', entityId: `x${n}`, occurredAt: '2026-10-01T08:00:00.000Z' },
  });
  const batch = (from: number, size: number) => Array.from({ length: size }, (_, i) => event(from + i));

  function build(batches: ReturnType<typeof batch>[]) {
    const claimPending = jest.fn(async () => batches.shift() ?? []);
    const markProcessed = jest.fn(async () => undefined);
    const repository = { claimPending, markProcessed, markFailedAttempt: jest.fn() } as unknown as OutboxEventRepository;
    const connections = { getClient: () => ({}) } as unknown as TenantConnectionManager;
    const prisma = { tenant: { findMany: async () => [{ schemaName: 't1' }] } } as unknown as PrismaService;
    const emitter = { emitAsync: jest.fn(async () => []) } as unknown as EventEmitter2;
    const service = new OutboxDispatcherService(repository, connections, prisma, emitter);
    const tick = () => (service as unknown as { tick: () => Promise<void> }).tick();
    return { service, tick, claimPending, markProcessed };
  }

  afterEach(() => jest.restoreAllMocks());

  it('keeps claiming full batches in the same tick until the queue is empty', async () => {
    const { tick, claimPending, markProcessed } = build([batch(0, 20), batch(20, 20), batch(40, 5)]);
    await tick();
    expect(markProcessed).toHaveBeenCalledTimes(45);
    expect(claimPending).toHaveBeenCalledTimes(3);
  });

  it('stops at the time budget so one tenant cannot hold the whole tick', async () => {
    let now = 0;
    jest.spyOn(Date, 'now').mockImplementation(() => (now += 700));
    const { tick, claimPending } = build(Array.from({ length: 50 }, (_, k) => batch(k * 20, 20)));
    await tick();
    // 700 ms a round: the budget (2 s) is passed after the third batch.
    expect(claimPending).toHaveBeenCalledTimes(3);
  });

  it('starts the next round at once while a tenant is still backed up, not after the poll interval (W4)', async () => {
    let now = 0;
    jest.spyOn(Date, 'now').mockImplementation(() => (now += 700));
    const { service, tick, claimPending, markProcessed } = build(Array.from({ length: 7 }, (_, k) => batch(k * 20, 20)));
    service.onModuleInit();
    try {
      await tick();
      // Follow-up rounds (3 batches each within the budget) run without waiting the 5 s poll.
      for (let i = 0; i < 50 && claimPending.mock.calls.length < 8; i++) await new Promise((r) => setTimeout(r, 5));
      expect(markProcessed).toHaveBeenCalledTimes(140);
      // 3 + 3 + 1 full + the empty claim that ends the backlog.
      expect(claimPending).toHaveBeenCalledTimes(8);
    } finally {
      await service.onModuleDestroy();
    }
  });
});
