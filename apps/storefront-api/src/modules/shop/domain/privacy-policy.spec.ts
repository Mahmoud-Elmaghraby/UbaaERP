import { defaultPrivacyPolicy, privacyPageHtml } from './privacy-policy';

describe('privacy policy', () => {
  it('names the shop and covers deleting the account', () => {
    const text = defaultPrivacyPolicy('العمدة');
    expect(text).toContain('العمدة');
    expect(text).toContain('مسح الحساب');
  });

  it('renders a right-to-left page and escapes what staff typed', () => {
    const html = privacyPageHtml('<b>shop</b>', 'line one\nline two\n\n<script>x</script>');
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('<p>line one<br>line two</p>');
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>shop</b>');
  });
});
