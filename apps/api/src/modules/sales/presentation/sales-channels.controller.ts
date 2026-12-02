import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import {
  channelSettlementQuerySchema,
  saveChannelSettlementSchema,
  saveSalesChannelSchema,
  type ChannelSettlementDto,
  type ChannelSettlementSummaryDto,
  type ChannelUnpaidOrderDto,
  type SalesChannelDto,
  type SaveChannelSettlementDto,
  type SaveSalesChannelDto,
  type ChannelSettlementQueryDto,
  type DocumentPageDto,
  LIST_PAGE_DEFAULT_SIZE,
} from '@erp-platform/contracts';
import { listScopeOf } from '../../../shared/list-scope/list-scope';
import { requestedPage, toDocumentPageDto } from '../../../shared/list-scope/paged-documents';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { CurrentUser } from '../../../shared/auth/current-user.decorator';
import type { JwtAccessPayload } from '../../../shared/auth/jwt-payload.type';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { SALES_PERMISSIONS as S } from '../../../shared/auth/trade-permissions';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { SalesChannelsService } from '../application/services/sales-channels.service';
import { ChannelSettlementsService } from '../application/services/channel-settlements.service';
import { PlanFeatureGuard } from '../../../shared/auth/plan-feature.guard';
import { RequireFeature } from '../../../shared/auth/require-feature.decorator';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { AuditChanges, AuditEntity, NoAudit } from '../../../shared/audit/audit-changes.interceptor';

/** Sales channels (Jumia, Noon, direct…) and their weekly marketplace settlements. */
@UseGuards(JwtAuthGuard, PermissionsGuard, PlanFeatureGuard)
@RequireFeature(FEATURE_KEYS.SALES_CHANNELS)
@AuditChanges('sales', 'sales_channel', { table: 'sales_channels' })
@Controller()
export class SalesChannelsController {
  constructor(
    private readonly channels: SalesChannelsService,
    private readonly settlements: ChannelSettlementsService,
    private readonly connections: TenantConnectionManager,
  ) {}

  @Get('sales-channels')
  @RequirePermissions(S.view)
  listChannels(@CurrentTenantSchema() schema: string): Promise<SalesChannelDto[]> {
    return this.channels.list(this.connections.getClient(schema));
  }

  @Post('sales-channels')
  @RequirePermissions(S.settingsManage)
  createChannel(
    @CurrentTenantSchema() schema: string,
    @Body(new ZodValidationPipe(saveSalesChannelSchema)) body: SaveSalesChannelDto,
  ): Promise<SalesChannelDto> {
    return this.channels.save(this.connections.getClient(schema), null, body);
  }

  @Put('sales-channels/:id')
  @RequirePermissions(S.settingsManage)
  updateChannel(
    @CurrentTenantSchema() schema: string,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(saveSalesChannelSchema)) body: SaveSalesChannelDto,
  ): Promise<SalesChannelDto> {
    return this.channels.save(this.connections.getClient(schema), id, body);
  }

  @Get('sales-channels/:id/unpaid-orders')
  @RequirePermissions(S.view)
  unpaidOrders(@CurrentTenantSchema() schema: string, @Param('id') id: string): Promise<ChannelUnpaidOrderDto[]> {
    return this.settlements.unpaidOrders(this.connections.getClient(schema), id);
  }

  @Get('channel-settlements')
  @RequirePermissions(S.view)
  async listSettlements(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(channelSettlementQuerySchema)) query: ChannelSettlementQueryDto,
  ): Promise<ChannelSettlementSummaryDto[] | DocumentPageDto<ChannelSettlementSummaryDto>> {
    const db = this.connections.getClient(schema);
    // With `limit`: one page (gap #59), the user's branches in SQL. Without: the plain list (one channel / scripts).
    const paging = requestedPage(query, LIST_PAGE_DEFAULT_SIZE);
    if (paging) {
      const page = await this.settlements.page(db, query, await listScopeOf(db, user), paging);
      return toDocumentPageDto(page, page.rows, paging);
    }
    return this.settlements.list(db, query.channelId);
  }

  @Get('channel-settlements/:id')
  @RequirePermissions(S.view)
  getSettlement(@CurrentTenantSchema() schema: string, @Param('id') id: string): Promise<ChannelSettlementDto> {
    return this.settlements.getById(this.connections.getClient(schema), id);
  }

  @AuditEntity('channel_settlement', { table: 'channel_settlements' })
  @Post('channel-settlements')
  @RequirePermissions(S.create)
  createSettlement(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(saveChannelSettlementSchema)) body: SaveChannelSettlementDto,
  ): Promise<ChannelSettlementDto> {
    return this.settlements.save(this.connections.getClient(schema), null, body, { actorUserId: user.sub });
  }

  @AuditEntity('channel_settlement', { table: 'channel_settlements' })
  @Put('channel-settlements/:id')
  @RequirePermissions(S.create)
  updateSettlement(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(saveChannelSettlementSchema)) body: SaveChannelSettlementDto,
  ): Promise<ChannelSettlementDto> {
    return this.settlements.save(this.connections.getClient(schema), id, body, { actorUserId: user.sub });
  }

  @NoAudit('the service writes the sales.channel_settlement.posted Outbox event')
  @Patch('channel-settlements/:id/post')
  @RequirePermissions(S.invoicesPost)
  postSettlement(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<ChannelSettlementDto> {
    return this.settlements.post(this.connections.getClient(schema), id, { schema, actorUserId: user.sub });
  }

  @AuditEntity('channel_settlement', { table: 'channel_settlements' })
  @Delete('channel-settlements/:id')
  @RequirePermissions(S.cancel)
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteSettlement(@CurrentTenantSchema() schema: string, @Param('id') id: string): Promise<void> {
    await this.settlements.delete(this.connections.getClient(schema), id);
  }
}
