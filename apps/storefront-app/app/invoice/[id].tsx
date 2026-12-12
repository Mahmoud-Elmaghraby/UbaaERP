import Ionicons from '@expo/vector-icons/Ionicons';
import { sfInvoiceDocumentSchema, type SfInvoiceDocumentDto } from '@erp-platform/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import * as Print from 'expo-print';
import { Redirect, Stack, useLocalSearchParams } from 'expo-router';
import * as Sharing from 'expo-sharing';
import { useTranslation } from 'react-i18next';
import { Platform, ScrollView, View } from 'react-native';
import { formatDay } from '../../src/account/account-logic';
import { api } from '../../src/api/api';
import { useSession } from '../../src/auth/session';
import { invoiceHtml, type InvoiceLabels } from '../../src/invoice/invoice-html';
import { formatMoney } from '../../src/lib/format';
import { theme } from '../../src/theme/theme';
import { Button, Centered, ErrorText, Loading, styles } from '../../src/ui/components';
import { Text, cairo } from '../../src/ui/text';

type MoneyDto = { amountMinorUnits: string; currency: string };

/** One of the customer's invoices as the shop prints it (tier A4), with a PDF to share (WhatsApp, e-mail…). */
export default function InvoiceScreen() {
  const { t } = useTranslation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const status = useSession((s) => s.status);
  const invoice = useQuery({
    queryKey: ['invoice', id],
    queryFn: () => api.get(`/app/v1/account/invoices/${encodeURIComponent(id)}`, { schema: sfInvoiceDocumentSchema }),
    enabled: status === 'signed_in',
  });

  const share = useMutation({
    mutationFn: async (printed: SfInvoiceDocumentDto) => {
      const labels = t('invoice.labels', { returnObjects: true }) as InvoiceLabels;
      const html = invoiceHtml(printed, labels, formatMoney, formatDay);
      // The web preview has no share sheet: the browser's print dialog saves a PDF instead.
      if (Platform.OS === 'web' || !(await Sharing.isAvailableAsync())) return Print.printAsync({ html });
      const { uri } = await Print.printToFileAsync({ html });
      await Sharing.shareAsync(uri, { mimeType: 'application/pdf', UTI: 'com.adobe.pdf', dialogTitle: t('invoice.shareTitle', { number: printed.document.number }) });
    },
  });

  if (status === 'signed_out') return <Redirect href="/login" />;

  const header = (
    <Stack.Screen
      options={{
        headerShown: true,
        title: invoice.data?.document.number ?? t('invoice.title'),
        headerStyle: { backgroundColor: theme.colors.primaryDark },
        headerTintColor: '#fff',
        headerTitleAlign: 'center',
        headerTitleStyle: cairo('700'),
      }}
    />
  );
  if (invoice.isPending) return (<>{header}<Loading /></>);
  if (invoice.isError)
    return (
      <>
        {header}
        <Centered>
          <ErrorText error={invoice.error} />
          <Button title={t('app.retry')} onPress={() => invoice.refetch()} />
        </Centered>
      </>
    );

  const { document: d, template } = invoice.data;
  const tot = d.totals;
  return (
    <>
      {header}
      <ScrollView style={{ backgroundColor: theme.colors.background }} contentContainerStyle={{ padding: theme.spacing(4), gap: theme.spacing(3) }}>
        <View style={[styles.card, { borderTopWidth: 4, borderTopColor: theme.colors.primary, gap: theme.spacing(1) }]}>
          <Text style={styles.title}>{template.title ?? d.title}</Text>
          <Text style={{ color: theme.colors.text, fontWeight: '700', textAlign: theme.textStart }}>{d.number}</Text>
          {d.company.name && <Text style={styles.muted}>{d.company.name}</Text>}
          {d.date && <Text style={styles.muted}>{`${t('invoice.labels.date')}: ${formatDay(d.date)}`}</Text>}
          {d.dueDate && <Text style={styles.muted}>{`${t('invoice.labels.dueDate')}: ${formatDay(d.dueDate)}`}</Text>}
          {d.fields.map((f) => (
            <Text key={f.label} style={styles.muted}>{`${f.label}: ${f.value}`}</Text>
          ))}
        </View>

        <View style={styles.card}>
          {d.lines.map((l, i) => (
            <View key={i} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: theme.spacing(3), paddingVertical: theme.spacing(1.5), borderBottomWidth: 1, borderBottomColor: theme.colors.background }}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: theme.colors.text, fontWeight: '600', textAlign: theme.textStart }}>{l.description}</Text>
                <Text style={styles.muted}>
                  {[l.quantity, l.unit].filter((v) => v != null && v !== '').join(' ')}
                  {l.unitPrice ? ` × ${formatMoney(l.unitPrice)}` : ''}
                </Text>
              </View>
              {l.amount && <Text style={{ color: theme.colors.primaryDark, fontWeight: '700' }}>{formatMoney(l.amount)}</Text>}
            </View>
          ))}
          {tot && (
            <View style={{ marginTop: theme.spacing(2), gap: theme.spacing(1) }}>
              <TotalRow label={t('invoice.labels.net')} value={tot.netAmount} />
              {tot.discountAmount?.amountMinorUnits !== '0' && <TotalRow label={t('invoice.labels.discount')} value={tot.discountAmount} />}
              <TotalRow label={t('invoice.labels.tableTax')} value={tot.tableTaxAmount} />
              <TotalRow label={t('invoice.labels.vat')} value={tot.vatAmount} />
              <TotalRow label={t('invoice.labels.withholding')} value={tot.withholdingAmount} />
              <TotalRow label={t('invoice.labels.total')} value={tot.totalAmount} strong />
              <TotalRow label={t('invoice.labels.paid')} value={tot.paidAmount} />
              <TotalRow label={t('invoice.labels.balance')} value={tot.balanceAmount} />
              {tot.amountInWords && <Text style={[styles.muted, { marginTop: theme.spacing(1) }]}>{tot.amountInWords}</Text>}
            </View>
          )}
          {d.notes && <Text style={[styles.muted, { marginTop: theme.spacing(2) }]}>{d.notes}</Text>}
        </View>

        <ErrorText error={share.error ? 'invoice.shareFailed' : null} />
        <Button title={share.isPending ? t('invoice.preparing') : t('invoice.share')} onPress={() => share.mutate(invoice.data)} loading={share.isPending} />
        <View style={{ flexDirection: 'row', justifyContent: 'center', gap: theme.spacing(1), alignItems: 'center' }}>
          <Ionicons name="logo-whatsapp" size={14} color={theme.colors.textMuted} />
          <Text style={[styles.muted, { textAlign: 'center' }]}>{t('invoice.shareHint')}</Text>
        </View>
      </ScrollView>
    </>
  );
}

function TotalRow({ label, value, strong }: { label: string; value: MoneyDto | null | undefined; strong?: boolean }) {
  if (!value) return null;
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
      <Text style={{ color: strong ? theme.colors.text : theme.colors.textMuted, fontWeight: strong ? '700' : '400' }}>{label}</Text>
      <Text style={{ color: strong ? theme.colors.primaryDark : theme.colors.text, fontWeight: strong ? '700' : '400', fontSize: strong ? theme.font.size.lg : theme.font.size.md }}>
        {formatMoney(value)}
      </Text>
    </View>
  );
}
