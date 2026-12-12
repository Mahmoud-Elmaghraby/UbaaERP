import { createHash, randomBytes, randomInt } from 'node:crypto';
import bcrypt from 'bcryptjs';

const BCRYPT_COST = 10;
/** Compared against when the account does not exist, so a missing phone costs the same time as a wrong password. */
const DUMMY_HASH = bcrypt.hashSync('storefront-dummy-password', BCRYPT_COST);

export const hashSecret = (plain: string): Promise<string> => bcrypt.hash(plain, BCRYPT_COST);

export async function verifySecret(plain: string, hash: string | null): Promise<boolean> {
  const ok = await bcrypt.compare(plain, hash ?? DUMMY_HASH);
  return ok && hash !== null;
}

/** A refresh token: 256 random bits. Stored as SHA-256 only — high entropy, so a fast hash is enough and indexable. */
export const newRefreshToken = (): string => randomBytes(32).toString('base64url');
export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

/** An 8-digit one-time invite code, easy to read out over the phone. Stored bcrypt-hashed (low entropy). */
export function newInviteCode(): string {
  return String(randomInt(0, 100_000_000)).padStart(8, '0');
}
