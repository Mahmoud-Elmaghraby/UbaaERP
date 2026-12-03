import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import * as bcrypt from 'bcryptjs';

/**
 * Password and PIN hashing (W2, docs/handover/10-simulation-report.md).
 *
 * New hashes use Node's built-in scrypt, which runs on libuv's thread pool: a login no longer blocks the event loop
 * (bcryptjs is pure JavaScript and held it ~225 ms per login at 12 rounds). Parameters are one of OWASP's scrypt
 * options (N=2^15, r=8, p=3 — 32 MiB per hash, ~145 ms), chosen over N=2^17/p=1 (128 MiB) to keep memory modest on the
 * desktop build and under a burst of logins.
 *
 * Hashes are self-describing (`$scrypt$ln=15,r=8,p=3$<salt>$<key>`, base64), so the parameters can be raised later:
 * verify() reports `needsRehash` for a hash made with other parameters — or for an old bcrypt hash, which is still
 * verified with bcryptjs — and the login rewrites it with the current ones.
 */

const LOG_N = 15;
const R = 8;
const P = 3;
const KEY_BYTES = 32;
const SALT_BYTES = 16;
/** 128 · N · r = 32 MiB; Node's default limit is exactly 32 MiB, so give headroom. */
const MAX_MEM = 64 * 1024 * 1024;
const PREFIX = '$scrypt$';

function derive(secret: string, salt: Buffer, logN: number, r: number, p: number, keyBytes: number): Promise<Buffer> {
  const options: ScryptOptions = { N: 2 ** logN, r, p, maxmem: Math.max(MAX_MEM, 256 * 2 ** logN * r) };
  return new Promise((resolve, reject) => {
    scrypt(secret.normalize('NFKC'), salt, keyBytes, options, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

/** A new hash of a password or PIN with the current parameters. */
export async function hashSecret(secret: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(secret, salt, LOG_N, R, P, KEY_BYTES);
  return `${PREFIX}ln=${LOG_N},r=${R},p=${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export interface SecretCheck {
  matches: boolean;
  /** The secret matched but its hash is a bcrypt one or uses other parameters: store hashSecret(secret) instead. */
  needsRehash: boolean;
}

/** Checks a password or PIN against a stored hash (scrypt, or a legacy bcrypt one). Never throws on a malformed hash. */
export async function verifySecret(secret: string, stored: string): Promise<SecretCheck> {
  if (stored.startsWith('$2')) {
    const matches = await bcrypt.compare(secret, stored);
    return { matches, needsRehash: matches };
  }
  const parsed = /^\$scrypt\$ln=(\d{1,2}),r=(\d{1,2}),p=(\d{1,2})\$([A-Za-z0-9+/=]+)\$([A-Za-z0-9+/=]+)$/.exec(stored);
  if (!parsed) return { matches: false, needsRehash: false };
  const [logN, r, p] = [Number(parsed[1]), Number(parsed[2]), Number(parsed[3])];
  if (logN < 1 || logN > 20 || r < 1 || p < 1) return { matches: false, needsRehash: false };
  const expected = Buffer.from(parsed[5]!, 'base64');
  if (expected.length === 0) return { matches: false, needsRehash: false };
  const actual = await derive(secret, Buffer.from(parsed[4]!, 'base64'), logN, r, p, expected.length);
  const matches = timingSafeEqual(actual, expected);
  return { matches, needsRehash: matches && (logN !== LOG_N || r !== R || p !== P || expected.length !== KEY_BYTES) };
}

/** The first of `candidates` whose hash matches `secret` — checked in parallel on the thread pool (supervisor PINs). */
export async function findMatchingSecret<T extends { hash: string | null }>(secret: string, candidates: readonly T[]): Promise<T | null> {
  const checks = await Promise.all(candidates.map(async (c) => (c.hash ? (await verifySecret(secret, c.hash)).matches : false)));
  const index = checks.indexOf(true);
  return index === -1 ? null : candidates[index]!;
}
