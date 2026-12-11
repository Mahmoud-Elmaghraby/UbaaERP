-- CreateTable
CREATE TABLE "sf_tenants" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "schema_name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "connector_type" TEXT NOT NULL,
    "connector_config_encrypted" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sf_tenants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sf_migration_failures" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "migration_file" TEXT NOT NULL,
    "error" TEXT NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sf_migration_failures_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sf_tenants_slug_key" ON "sf_tenants"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "sf_tenants_schema_name_key" ON "sf_tenants"("schema_name");

-- AddForeignKey
ALTER TABLE "sf_migration_failures" ADD CONSTRAINT "sf_migration_failures_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "sf_tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
