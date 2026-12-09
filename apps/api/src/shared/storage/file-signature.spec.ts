import { contentMatchesType } from './file-signature';

const pad = (bytes: number[] | string) => Buffer.concat([typeof bytes === 'string' ? Buffer.from(bytes, 'latin1') : Buffer.from(bytes), Buffer.alloc(16)]);

describe('contentMatchesType', () => {
  it('accepts real PDF / JPEG / PNG / WebP headers', () => {
    expect(contentMatchesType(pad('%PDF-1.7'), 'application/pdf')).toBe(true);
    expect(contentMatchesType(pad([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg')).toBe(true);
    expect(contentMatchesType(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'image/png')).toBe(true);
    expect(contentMatchesType(pad('RIFF\x00\x00\x00\x00WEBPVP8 '), 'image/webp')).toBe(true);
  });

  it('refuses content that is not what it claims, and unknown types', () => {
    expect(contentMatchesType(pad('<html><script>alert(1)</script>'), 'image/png')).toBe(false);
    expect(contentMatchesType(pad('%PDF-1.7'), 'image/jpeg')).toBe(false);
    expect(contentMatchesType(pad('<svg xmlns="http://www.w3.org/2000/svg">'), 'image/svg+xml')).toBe(false);
    expect(contentMatchesType(Buffer.from('%PDF'), 'application/pdf')).toBe(false);
  });
});
