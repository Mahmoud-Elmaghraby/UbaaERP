import type { SfInvoiceDocumentDto } from '@erp-platform/contracts';

type MoneyDto = { amountMinorUnits: string; currency: string };

export interface InvoiceLabels {
  item: string;
  quantity: string;
  unitPrice: string;
  amount: string;
  net: string;
  discount: string;
  tableTax: string;
  vat: string;
  withholding: string;
  total: string;
  paid: string;
  balance: string;
  date: string;
  dueDate: string;
  taxNumber: string;
}

export const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/**
 * The invoice as an A4 HTML page for expo-print → PDF (tier A4): the same document and template the shop prints from
 * Ubaa (accent colour, header note, terms, footer, amount in words), right-to-left. Every value from the server is
 * escaped. Money is formatted by the caller (exact BigInt formatting, never floats).
 */
export function invoiceHtml(printed: SfInvoiceDocumentDto, labels: InvoiceLabels, formatMoney: (m: MoneyDto) => string, formatDay: (d: string) => string): string {
  const { document: d, template: tpl } = printed;
  const e = (v: string | null | undefined) => (v ? escapeHtml(v) : '');
  const accent = /^#[0-9a-fA-F]{6}$/.test(tpl.accentColor) ? tpl.accentColor : '#0F77C8';
  // Numbers, phones and e-mails keep their own left-to-right order inside the Arabic page.
  const ltr = (v: string | null | undefined) => (v ? `<bdi dir="ltr">${escapeHtml(v)}</bdi>` : '');
  const company = [
    e(d.company.address),
    ltr(d.company.phone),
    ltr(d.company.email),
    d.company.taxRegistrationNumber ? `${e(labels.taxNumber)}: ${ltr(d.company.taxRegistrationNumber)}` : '',
  ]
    .filter(Boolean)
    .map((v) => `<div>${v}</div>`)
    .join('');
  const showUnit = tpl.showUnit;
  const lines = d.lines
    .map(
      (l, i) => `<tr>
        <td>${i + 1}</td>
        <td class="desc">${e(l.description)}${tpl.showSku && l.sku ? `<div class="muted">${e(l.sku)}</div>` : ''}${l.details ? `<div class="muted">${e(l.details)}</div>` : ''}</td>
        <td>${l.quantity ?? ''}${showUnit && l.unit ? ` ${e(l.unit)}` : ''}</td>
        <td>${l.unitPrice ? e(formatMoney(l.unitPrice)) : ''}</td>
        <td>${l.amount ? e(formatMoney(l.amount)) : ''}</td>
      </tr>`,
    )
    .join('');
  const t = d.totals;
  const row = (label: string, m: MoneyDto | null | undefined, strong = false) =>
    m ? `<tr class="${strong ? 'grand' : ''}"><td>${e(label)}</td><td>${e(formatMoney(m))}</td></tr>` : '';
  const totals = t
    ? `<table class="totals">
        ${row(labels.net, t.netAmount)}
        ${t.discountAmount && t.discountAmount.amountMinorUnits !== '0' ? row(labels.discount, t.discountAmount) : ''}
        ${tpl.showTaxDetails ? row(labels.tableTax, t.tableTaxAmount) + row(labels.vat, t.vatAmount) + row(labels.withholding, t.withholdingAmount) : ''}
        ${row(labels.total, t.totalAmount, true)}
        ${row(labels.paid, t.paidAmount)}
        ${row(labels.balance, t.balanceAmount)}
      </table>
      ${tpl.showAmountInWords && t.amountInWords ? `<p class="words">${e(t.amountInWords)}</p>` : ''}`
    : '';
  const fields = [
    d.date ? `<div><span class="muted">${e(labels.date)}:</span> ${e(formatDay(d.date))}</div>` : '',
    d.dueDate ? `<div><span class="muted">${e(labels.dueDate)}:</span> ${e(formatDay(d.dueDate))}</div>` : '',
    ...d.fields.map((f) => `<div><span class="muted">${e(f.label)}:</span> ${e(f.value)}</div>`),
  ].join('');
  const logo = tpl.showLogo && d.company.logoUrl && /^https:\/\//.test(d.company.logoUrl) ? `<img class="logo" src="${e(d.company.logoUrl)}" />` : '';

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8" />
<link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;700&display=swap" rel="stylesheet" />
<style>
  @page { size: A4; margin: 14mm; }
  body { font-family: 'Cairo', 'Segoe UI', Tahoma, sans-serif; color: #0B2D4D; font-size: 12px; margin: 0; }
  .head { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 3px solid ${accent}; padding-bottom: 10px; }
  .logo { max-height: 60px; max-width: 160px; }
  h1 { color: ${accent}; font-size: 22px; margin: 0; }
  h2 { font-size: 16px; margin: 0 0 4px; }
  .muted { color: #5B6B7C; }
  .meta { display: flex; justify-content: space-between; margin: 12px 0; gap: 16px; }
  .box { border: 1px solid #DDE3EA; border-radius: 8px; padding: 8px 10px; flex: 1; }
  table.lines { width: 100%; border-collapse: collapse; margin-top: 8px; }
  table.lines th { background: ${accent}; color: #fff; padding: 6px; font-weight: 700; }
  table.lines td { padding: 6px; border-bottom: 1px solid #DDE3EA; text-align: center; }
  table.lines td.desc { text-align: right; }
  table.totals { margin-top: 10px; margin-right: auto; min-width: 45%; border-collapse: collapse; }
  table.totals td { padding: 4px 8px; }
  table.totals td:last-child { text-align: left; }
  table.totals tr.grand td { font-weight: 700; font-size: 14px; border-top: 2px solid ${accent}; }
  .words { font-weight: 700; }
  .note { margin-top: 12px; white-space: pre-wrap; }
  .footer { margin-top: 24px; text-align: center; color: #5B6B7C; white-space: pre-wrap; }
</style></head>
<body>
  <div class="head">
    <div><h2>${e(d.company.name)}</h2><div class="muted">${company}</div></div>
    ${logo}
  </div>
  ${tpl.headerNote ? `<p class="note">${e(tpl.headerNote)}</p>` : ''}
  <div class="meta">
    <div class="box"><h1>${e(tpl.title ?? d.title)}</h1><div><strong>${ltr(d.number)}</strong></div>${fields}</div>
    ${d.party ? `<div class="box"><div class="muted">${e(d.party.roleLabel)}</div><h2>${e(d.party.name)}</h2>${d.party.address ? `<div>${e(d.party.address)}</div>` : ''}${d.party.phone ? `<div>${ltr(d.party.phone)}</div>` : ''}${d.party.taxNumber ? `<div>${e(labels.taxNumber)}: ${ltr(d.party.taxNumber)}</div>` : ''}</div>` : ''}
  </div>
  <table class="lines">
    <thead><tr><th>#</th><th>${e(labels.item)}</th><th>${e(labels.quantity)}</th><th>${e(labels.unitPrice)}</th><th>${e(labels.amount)}</th></tr></thead>
    <tbody>${lines}</tbody>
  </table>
  ${totals}
  ${d.notes ? `<p class="note">${e(d.notes)}</p>` : ''}
  ${tpl.termsText ? `<p class="note muted">${e(tpl.termsText)}</p>` : ''}
  ${tpl.footerText ? `<div class="footer">${e(tpl.footerText)}</div>` : ''}
</body></html>`;
}
