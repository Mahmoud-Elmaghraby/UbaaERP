import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import {
  createProductSchema,
  updateProductSchema,
  createProductVariantSchema,
  updateProductVariantSchema,
  createProductBarcodeSchema,
  generateProductVariantsSchema,
  productBarcodeSchema,
  type CreateProductBarcodeDto,
  type GenerateProductVariantsDto,
  type ProductBarcodeDto,
  type UpdateProductVariantDto,
  type ProductDto,
  type ProductWithVariantsDto,
  type CreateProductDto,
  type UpdateProductDto,
  type ProductVariantDto,
  type CreateProductVariantDto,
} from '@erp-platform/contracts';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { CurrentTenantSchema } from '../../../shared/auth/current-tenant-schema.decorator';
import { CurrentUser } from '../../../shared/auth/current-user.decorator';
import type { JwtAccessPayload } from '../../../shared/auth/jwt-payload.type';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../../shared/auth/permissions.guard';
import { RequireAnyPermission, RequirePermissions } from '../../../shared/auth/require-permissions.decorator';
import { CATALOG_READ_PERMISSIONS, INVENTORY_PERMISSIONS as P, canViewPurchasePrices, withoutPurchasePrices } from '../../../shared/auth/inventory-permissions';
import { ZodValidationPipe } from '../../../shared/validation/zod-validation.pipe';
import { productPageQuerySchema, LIST_PAGE_DEFAULT_SIZE, type DocumentPageDto, type ProductDto as ProductListDto, type ProductPageQueryDto } from '@erp-platform/contracts';
import { listScopeOf } from '../../../shared/list-scope/list-scope';
import { documentFiltersOf, requestedPage, toDocumentPageDto } from '../../../shared/list-scope/paged-documents';
import { ProductImagesService } from '../application/services/product-images.service';
import { ProductsService } from '../application/services/products.service';
import { InventoryEventPublisher } from '../infrastructure/events/inventory-event-publisher';
import { productInputFromDto, productToDto, productWithVariantsToDto, variantPricesFromDto, variantToDto } from './product.mapper';
import { AuditChanges, AuditEntity } from '../../../shared/audit/audit-changes.interceptor';

@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions(P.productsManage)
@AuditChanges('inventory', 'product', { table: 'products' })
@Controller('products')
export class ProductsController {
  constructor(
    private readonly service: ProductsService,
    private readonly connections: TenantConnectionManager,
    private readonly events: InventoryEventPublisher,
    private readonly images: ProductImagesService,
  ) {}

  @Get()
  @RequirePermissions()
  @RequireAnyPermission(...CATALOG_READ_PERMISSIONS)
  async list(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Query(new ZodValidationPipe(productPageQuerySchema)) query: ProductPageQueryDto,
  ): Promise<ProductDto[] | DocumentPageDto<ProductListDto>> {
    const db = this.connections.getClient(schema);
    // With `limit`: one page of the items (gap #59) — active / inactive, category (with its sub-categories), search
    // by code, name, SKU or barcode — with only the page's thumbnails. Without: the plain list.
    const paging = requestedPage(query, LIST_PAGE_DEFAULT_SIZE);
    if (paging) {
      const page = await this.service.page(db, { ...documentFiltersOf(query), partyId: undefined, categoryId: query.categoryId }, await listScopeOf(db, user), paging);
      const thumbs = await this.images.primaryThumbnailUrls(db, page.rows.map((product) => product.id));
      const items = page.rows.map((product) => ({ ...productToDto(product), imageUrl: thumbs.get(product.id) ?? null }));
      return toDocumentPageDto(page, canViewPurchasePrices(user.permissions) ? items : withoutPurchasePrices(items), paging);
    }
    const imageUrls = await this.images.primaryThumbnailUrls(db);
    const products = (await this.service.list(db)).map((product) => ({
      ...productToDto(product),
      imageUrl: imageUrls.get(product.id) ?? null,
    }));
    return canViewPurchasePrices(user.permissions) ? products : withoutPurchasePrices(products);
  }

  @Get('variant-options')
  @RequirePermissions()
  @RequireAnyPermission(...CATALOG_READ_PERMISSIONS)
  variantOptions(@CurrentTenantSchema() schema: string): Promise<{ name: string; values: string[] }[]> {
    return this.service.variantOptionSuggestions(this.connections.getClient(schema));
  }

  @Get(':id')
  @RequirePermissions()
  @RequireAnyPermission(...CATALOG_READ_PERMISSIONS)
  async getById(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<ProductWithVariantsDto> {
    const db = this.connections.getClient(schema);
    const product = productWithVariantsToDto(await this.service.getById(db, id));
    return canViewPurchasePrices(user.permissions) ? product : withoutPurchasePrices(product);
  }

  @Post()
  async create(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Body(new ZodValidationPipe(createProductSchema)) body: CreateProductDto,
  ): Promise<ProductWithVariantsDto> {
    const db = this.connections.getClient(schema);
    const product = await this.service.create(db, productInputFromDto(body));
    return productWithVariantsToDto(product);
  }

  @Patch(':id')
  async update(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updateProductSchema)) body: UpdateProductDto,
  ): Promise<ProductDto> {
    const db = this.connections.getClient(schema);
    // A user who can't see purchase prices got null in the form — never let that wipe the stored price.
    const input = canViewPurchasePrices(user.permissions) ? body : { ...body, purchasePrice: undefined };
    const product = await this.service.update(db, id, productInputFromDto(input));
    return productToDto(product);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
  ): Promise<void> {
    const db = this.connections.getClient(schema);
    const images = await this.images.snapshot(db, id);
    await this.service.delete(db, id);
    await this.images.removeSnapshot(images);
  }

  @AuditEntity('product_variant', { table: 'product_variants', idParam: 'variantId' })
  @Post(':id/variants')
  async addVariant(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(createProductVariantSchema)) body: CreateProductVariantDto,
  ): Promise<ProductVariantDto> {
    const db = this.connections.getClient(schema);
    const variant = await this.service.addVariant(db, id, body);
    return variantToDto(variant);
  }

  @AuditEntity('product_variant', { table: 'product_variants', idParam: 'variantId' })
  @Patch(':id/variants/:variantId')
  async updateVariant(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Param('variantId') variantId: string,
    @Body(new ZodValidationPipe(updateProductVariantSchema)) body: UpdateProductVariantDto,
  ): Promise<ProductVariantDto> {
    const db = this.connections.getClient(schema);
    const { salePrice, purchasePrice, ...rest } = body;
    const variant = await this.service.updateVariant(db, id, variantId, { ...rest, ...variantPricesFromDto({ salePrice, purchasePrice }) });
    return variantToDto(variant);
  }

  /** Variant matrix — every missing combination of the given option values (e.g. sizes × colours). */
  @AuditEntity('product', { action: 'variants_generated' })
  @Post(':id/variants/generate')
  async generateVariants(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(generateProductVariantsSchema)) body: GenerateProductVariantsDto,
  ): Promise<ProductVariantDto[]> {
    const db = this.connections.getClient(schema);
    const created = await this.service.generateVariants(db, id, body.options);
    return created.map((variant) => variantToDto(variant));
  }

  @Get(':id/variants/:variantId/barcodes')
  @RequirePermissions()
  @RequireAnyPermission(...CATALOG_READ_PERMISSIONS)
  async listBarcodes(
    @CurrentTenantSchema() schema: string,
    @Param('id') id: string,
    @Param('variantId') variantId: string,
  ): Promise<ProductBarcodeDto[]> {
    const barcodes = await this.service.listVariantBarcodes(this.connections.getClient(schema), id, variantId);
    return barcodes.map((barcode) => productBarcodeSchema.parse(barcode));
  }

  @AuditEntity('product_variant', { idParam: 'variantId', children: [{ table: 'product_barcodes', parentKey: 'product_variant_id', key: ['barcode'], name: 'barcode' }], action: 'barcode_added' })
  @Post(':id/variants/:variantId/barcodes')
  async addBarcode(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Param('variantId') variantId: string,
    @Body(new ZodValidationPipe(createProductBarcodeSchema)) body: CreateProductBarcodeDto,
  ): Promise<ProductBarcodeDto> {
    const barcode = await this.service.addVariantBarcode(this.connections.getClient(schema), id, variantId, body);
    return productBarcodeSchema.parse(barcode);
  }

  @AuditEntity('product_variant', { idParam: 'variantId', children: [{ table: 'product_barcodes', parentKey: 'product_variant_id', key: ['barcode'], name: 'barcode' }], action: 'barcode_removed' })
  @Delete(':id/variants/:variantId/barcodes/:barcodeId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeBarcode(
    @CurrentTenantSchema() schema: string,
    @CurrentUser() user: JwtAccessPayload,
    @Param('id') id: string,
    @Param('variantId') variantId: string,
    @Param('barcodeId') barcodeId: string,
  ): Promise<void> {
    await this.service.removeVariantBarcode(this.connections.getClient(schema), id, variantId, barcodeId);
  }
}
