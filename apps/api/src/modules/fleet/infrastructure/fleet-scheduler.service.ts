import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../../shared/database/prisma.service';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { isOutboxFeatureEnabled } from '../../../shared/events/outbox-feature-gate';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { VehicleRentService } from '../application/vehicle-rent.service';

const FIRST_RUN_DELAY_MS = 3 * 60 * 1000;
const INTERVAL_MS = 60 * 60 * 1000;

/**
 * Makes the rented vehicles' rent months on their due dates (migration 0162) for every tenant with the fleet on.
 * Hourly, in-process (same reasoning as AccountingSchedulerService: no scheduler dependency). Idempotent — one month
 * per contract and due date (UNIQUE), so a re-run or a second instance never makes a month twice.
 */
@Injectable()
export class FleetSchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FleetSchedulerService.name);
  private timers: ReturnType<typeof setTimeout>[] = [];
  private running: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly connections: TenantConnectionManager,
    private readonly rent: VehicleRentService,
  ) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    const first = setTimeout(() => this.trigger(), FIRST_RUN_DELAY_MS);
    const every = setInterval(() => this.trigger(), INTERVAL_MS);
    first.unref?.();
    every.unref?.();
    this.timers = [first, every];
  }

  async onModuleDestroy(): Promise<void> {
    for (const timer of this.timers) clearTimeout(timer);
    if (this.running) await this.running;
  }

  private trigger(): void {
    if (this.running) return;
    this.running = this.runAll().finally(() => {
      this.running = null;
    });
  }

  private async runAll(): Promise<void> {
    try {
      const tenants = await this.prisma.tenant.findMany({ select: { schemaName: true } });
      for (const { schemaName } of tenants) {
        try {
          if (!(await isOutboxFeatureEnabled(schemaName, FEATURE_KEYS.FLEET))) continue;
          const result = await this.rent.generateDue(this.connections.getClient(schemaName), { schema: schemaName, userId: null });
          if (result.made > 0) this.logger.log(`Rent months for "${schemaName}": ${result.made} made, ${result.posted} posted.`);
        } catch (err) {
          this.logger.warn(`Rent months failed for "${schemaName}": ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    } catch (err) {
      this.logger.error(`Could not list tenants for fleet jobs: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
