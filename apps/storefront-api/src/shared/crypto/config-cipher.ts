import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * AES-256-GCM for small secrets kept in the database (a client's connector settings: ERP URL, integration key,
 * webhook secret). One key, STOREFRONT_SECRETS_KEY (32 bytes, base64), read when first needed so the API still
 * boots before any client is connected. Output: base64 of iv ‖ tag ‖ ciphertext. Tampering fails to decrypt.
 */
export class ConfigCipher {
  private key: Buffer | null = null;

  constructor(private readonly rawKey: string | undefined) {}

  private getKey(): Buffer {
    if (this.key) return this.key;
    if (!this.rawKey) throw new Error('STOREFRONT_SECRETS_KEY is not set: needed to store or read a connector configuration.');
    const key = Buffer.from(this.rawKey, 'base64');
    if (key.length !== 32) throw new Error(`STOREFRONT_SECRETS_KEY must decode to 32 bytes; got ${key.length}.`);
    this.key = key;
    return key;
  }

  encrypt(plaintext: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.getKey(), iv);
    const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
  }

  decrypt(encoded: string): string {
    const raw = Buffer.from(encoded, 'base64');
    const decipher = createDecipheriv(ALGORITHM, this.getKey(), raw.subarray(0, IV_BYTES));
    decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8');
  }
}
