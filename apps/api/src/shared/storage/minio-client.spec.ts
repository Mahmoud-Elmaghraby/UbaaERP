import { minioCredential } from './minio-client';

describe('minioCredential', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it('refuses the dev default in production when files go to MinIO', () => {
    process.env.NODE_ENV = 'production';
    process.env.STORAGE_DRIVER = 'minio';
    delete process.env.MINIO_ACCESS_KEY;
    expect(() => minioCredential('MINIO_ACCESS_KEY', 'erp_minio')).toThrow('MINIO_ACCESS_KEY is not set');
  });

  it('does not need MinIO keys in production when files are stored locally', () => {
    process.env.NODE_ENV = 'production';
    process.env.STORAGE_DRIVER = 'local';
    delete process.env.MINIO_ACCESS_KEY;
    expect(minioCredential('MINIO_ACCESS_KEY', 'erp_minio')).toBe('erp_minio');
  });

  it('uses the key that is set', () => {
    process.env.NODE_ENV = 'production';
    process.env.STORAGE_DRIVER = 'minio';
    process.env.MINIO_ACCESS_KEY = 'real-key';
    expect(minioCredential('MINIO_ACCESS_KEY', 'erp_minio')).toBe('real-key');
  });
});
