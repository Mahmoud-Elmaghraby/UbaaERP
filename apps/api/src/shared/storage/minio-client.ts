import { Client as MinioClient } from 'minio';
import { getStorageDriver } from '../config/deployment';

export const MINIO_CLIENT = Symbol('MINIO_CLIENT');
export const MINIO_BUCKET = Symbol('MINIO_BUCKET');

/**
 * The single MinIO client configuration (env: MINIO_*). `region` is set
 * explicitly so presigning never needs a network round trip to discover it
 * (presigning a page of item thumbnails must stay a local computation).
 */
export function createMinioClient(): MinioClient {
  return new MinioClient({
    endPoint: process.env.MINIO_ENDPOINT ?? 'localhost',
    port: Number(process.env.MINIO_PORT ?? 9000),
    useSSL: process.env.MINIO_USE_SSL === 'true',
    accessKey: minioCredential('MINIO_ACCESS_KEY', 'erp_minio'),
    secretKey: minioCredential('MINIO_SECRET_KEY', 'erp_minio_password'),
    region: process.env.MINIO_REGION ?? 'us-east-1',
  });
}

export function getStorageBucketName(): string {
  return process.env.MINIO_ATTACHMENTS_BUCKET ?? 'erp-attachments';
}

/**
 * The docker-compose defaults are for local dev only: production must set its own (security review 2026-12-09).
 * Only when files go to MinIO: with STORAGE_DRIVER=local (desktop, the demo server) the client is never used.
 */
export function minioCredential(name: 'MINIO_ACCESS_KEY' | 'MINIO_SECRET_KEY', devDefault: string): string {
  const value = process.env[name];
  if (value) return value;
  if (process.env.NODE_ENV === 'production' && getStorageDriver() === 'minio') throw new Error(`${name} is not set. Refusing the docker-compose default in production.`);
  return devDefault;
}
