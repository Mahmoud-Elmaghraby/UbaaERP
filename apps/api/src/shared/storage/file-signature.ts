/**
 * Whether a file's first bytes match the type the browser declared (security review 2026-12-09). The allow-lists
 * check only the declared type, so an HTML or script file could be uploaded as "image/png"; it was still served
 * as PNG with `nosniff`, but a file is now refused unless its content really is what it claims.
 */
const SIGNATURES: Record<string, (head: Buffer) => boolean> = {
  'application/pdf': (head) => head.subarray(0, 5).toString('latin1') === '%PDF-',
  'image/jpeg': (head) => head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff,
  'image/png': (head) => head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/webp': (head) => head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP',
};

/** True when the declared type has a known signature and the content starts with it. */
export function contentMatchesType(buffer: Buffer, mimeType: string): boolean {
  const check = SIGNATURES[mimeType];
  return Boolean(check && buffer.length >= 12 && check(buffer));
}
