import * as bcrypt from 'bcryptjs';
import { findMatchingSecret, hashSecret, verifySecret } from './password-hash';

describe('password-hash (W2)', () => {
  it('hashes with scrypt in a self-describing format, salted', async () => {
    const a = await hashSecret('Correct horse 1');
    const b = await hashSecret('Correct horse 1');
    expect(a).toMatch(/^\$scrypt\$ln=15,r=8,p=3\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(a).not.toBe(b);
  });

  it('verifies the right secret and refuses a wrong one', async () => {
    const hash = await hashSecret('Correct horse 1');
    await expect(verifySecret('Correct horse 1', hash)).resolves.toEqual({ matches: true, needsRehash: false });
    await expect(verifySecret('Correct horse 2', hash)).resolves.toEqual({ matches: false, needsRehash: false });
  });

  it('still accepts an old bcrypt hash and asks for a rehash', async () => {
    const legacy = await bcrypt.hash('OldPassw0rd', 4);
    await expect(verifySecret('OldPassw0rd', legacy)).resolves.toEqual({ matches: true, needsRehash: true });
    await expect(verifySecret('wrong', legacy)).resolves.toEqual({ matches: false, needsRehash: false });
  });

  it('asks for a rehash when the hash uses other scrypt parameters', async () => {
    const current = await hashSecret('pw');
    const weaker = current.replace('ln=15,r=8,p=3', 'ln=10,r=8,p=1');
    // Same salt and key bytes under other parameters don't match — so build a real weaker hash.
    const { scryptSync } = await import('node:crypto');
    const salt = Buffer.from('0123456789abcdef');
    const key = scryptSync('pw', salt, 32, { N: 2 ** 10, r: 8, p: 1 });
    const real = `$scrypt$ln=10,r=8,p=1$${salt.toString('base64')}$${key.toString('base64')}`;
    await expect(verifySecret('pw', real)).resolves.toEqual({ matches: true, needsRehash: true });
    await expect(verifySecret('pw', weaker)).resolves.toEqual({ matches: false, needsRehash: false });
  });

  it('never throws on a malformed hash', async () => {
    for (const bad of ['', 'plain', '$scrypt$ln=15,r=8,p=3$$', '$scrypt$ln=99,r=8,p=3$AAAA$AAAA', '$argon2id$v=19$x']) {
      await expect(verifySecret('pw', bad)).resolves.toEqual({ matches: false, needsRehash: false });
    }
  });

  it('finds the matching candidate among several (supervisor PINs)', async () => {
    const candidates = [
      { id: 'a', hash: await hashSecret('1111') },
      { id: 'b', hash: null },
      { id: 'c', hash: await bcrypt.hash('2222', 4) },
    ];
    await expect(findMatchingSecret('2222', candidates)).resolves.toMatchObject({ id: 'c' });
    await expect(findMatchingSecret('1111', candidates)).resolves.toMatchObject({ id: 'a' });
    await expect(findMatchingSecret('3333', candidates)).resolves.toBeNull();
  });
});
