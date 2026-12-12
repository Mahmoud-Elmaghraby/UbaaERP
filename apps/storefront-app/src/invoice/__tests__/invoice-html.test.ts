import type { SfInvoiceDocumentDto } from '@erp-platform/contracts';
import { escapeHtml, invoiceHtml, type InvoiceLabels } from '../invoice-html';

const egp = (minor: number) => ({ amountMinorUnits: String(minor), currency: 'EGP' });
const labels = new Proxy({} as InvoiceLabels, { get: (_t, key) => `L:${String(key)}` });
const money = (m: { amountMinorUnits: string }) => `M${m.amountMinorUnits}`;
const day = (d: string) => `D${d}`;

const printed = (patch: Partial<SfInvoiceDocumentDto['template']> = {}): SfInvoiceDocumentDto => ({
  document: {
    documentType: 'sales_invoice', id: 'i1', title: 'فاتورة مبيعات', number: 'INV-7', status: 'posted', statusLabel: null,
    date: '2026-12-01', dueDate: '2026-12-15', currency: 'EGP',
    company: { name: 'Alomda <Co>', address: 'Cairo', taxRegistrationNumber: '123', commercialRegister: null, phone: null, email: null, website: null, logoUrl: 'http://insecure/logo.png' },
    party: { roleLabel: 'العميل', name: 'بقالة "النور"' },
    fields: [{ label: 'المندوب', value: 'أحمد' }],
    lines: [{ description: 'Bar <b>', sku: 'SKU-1', quantity: 3, unit: 'كرتونة', unitPrice: egp(1000), amount: egp(3000) }],
    totals: { netAmount: egp(3000), discountAmount: egp(0), vatAmount: egp(420), totalAmount: egp(3420), amountInWords: 'ثلاثة آلاف' },
    notes: null, paperSizes: ['a4'],
  },
  template: {
    paperSize: 'a4', title: null, showLogo: true, accentColor: '#123456', showSku: true, showUnit: true, showTaxDetails: true,
    showAmountInWords: true, showSignatures: true, headerNote: null, termsText: 'الشروط', footerText: null, ...patch,
  },
});

describe('invoiceHtml', () => {
  it('escapes every server value', () => {
    const html = invoiceHtml(printed(), labels, money, day);
    expect(html).toContain('Alomda &lt;Co&gt;');
    expect(html).toContain('Bar &lt;b&gt;');
    expect(html).toContain('بقالة &quot;النور&quot;');
    expect(html).not.toContain('<b>');
    expect(escapeHtml(`<a href='x'>&`)).toBe('&lt;a href=&#39;x&#39;&gt;&amp;');
  });

  it("follows the shop's template: accent colour, sku, tax details, amount in words, terms", () => {
    const html = invoiceHtml(printed(), labels, money, day);
    expect(html).toContain('#123456');
    expect(html).toContain('SKU-1');
    expect(html).toContain('M420');
    expect(html).toContain('ثلاثة آلاف');
    expect(html).toContain('الشروط');
    expect(html).toContain('D2026-12-01'); // dates go through the caller's formatter
    expect(html).not.toContain('L:discount'); // a zero discount is not printed

    const plain = invoiceHtml(printed({ showSku: false, showTaxDetails: false, showAmountInWords: false, accentColor: 'red;x' }), labels, money, day);
    expect(plain).not.toContain('SKU-1');
    expect(plain).not.toContain('M420');
    expect(plain).not.toContain('ثلاثة آلاف');
    expect(plain).toContain('#0F77C8'); // an invalid colour falls back to the brand blue
  });

  it('only embeds an https logo', () => {
    expect(invoiceHtml(printed(), labels, money, day)).not.toContain('<img');
    const withLogo = printed();
    withLogo.document.company.logoUrl = 'https://cdn.example/logo.png';
    expect(invoiceHtml(withLogo, labels, money, day)).toContain('<img class="logo" src="https://cdn.example/logo.png"');
  });

  it('is right-to-left Arabic A4', () => {
    const html = invoiceHtml(printed(), labels, money, day);
    expect(html).toContain('<html lang="ar" dir="rtl">');
    expect(html).toContain('size: A4');
  });
});
