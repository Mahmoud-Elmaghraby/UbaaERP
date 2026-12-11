import { Controller, Get, HttpException, HttpStatus } from '@nestjs/common';
import { PrismaService } from '../database/public/prisma.service';
import { StorefrontConnectionManager } from '../shared/tenancy/storefront-connection-manager';

/** Unauthenticated liveness / readiness: is the storefront database reachable. */
@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly connections: StorefrontConnectionManager,
  ) {}

  @Get()
  async check(): Promise<{ status: 'ok'; database: 'ok'; activeSchemas: number }> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch (err) {
      throw new HttpException({ status: 'error', database: 'unreachable' }, HttpStatus.SERVICE_UNAVAILABLE, { cause: err });
    }
    return { status: 'ok', database: 'ok', activeSchemas: this.connections.activeSchemaCount };
  }
}
