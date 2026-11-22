import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../../../shared/database/prisma.service';
import { TenantConnectionManager } from '../../../../shared/tenancy/tenant-connection-manager';
import { isOutboxFeatureEnabled } from '../../../../shared/events/outbox-feature-gate';
import { FEATURE_KEYS } from '../../../../shared/plans/feature-catalog';
import { AmortisationSchedulesService } from '../../application/services/amortisation-schedules.service';

const FIRST_RUN_DELAY_MS = 3 * 60 * 1000;
/** Checked every 6 hours so a month end is picked up the same day; the work itself is daily (month ends). */
const INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * Posts the due monthly releases of prepaid-expense / deferred-revenue
 * schedules for every tenant with Accounting on. Same in-process
 * setInterval approach as AccountingSchedulerService (kept as its own class
 * so neither job's failure blocks the other). Idempotent per line (the line
 * row lock + createAuto's unique source reference), so a re-run or a second
 * instance never double-books.
 */
@Injectable()
export class AmortisationSchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AmortisationSchedulerService.name);
  private timers: ReturnType<typeof setTimeout>[] = [];
  private running: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly connections: TenantConnectionManager,
    private readonly schedules: AmortisationSchedulesService,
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
          if (!(await isOutboxFeatureEnabled(schemaName, FEATURE_KEYS.ACCOUNTING))) continue;
          const result = await this.schedules.postDue(this.connections.getClient(schemaName));
          if (result.failed.length > 0) {
            this.logger.warn(`Amortisation for "${schemaName}": ${result.failed.length} month(s) could not post.`);
          }
        } catch (err) {
          this.logger.warn(`Amortisation job failed for "${schemaName}": ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    } catch (err) {
      this.logger.error(`Could not list tenants for amortisation: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
