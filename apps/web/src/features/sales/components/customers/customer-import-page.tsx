import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Download, FileSpreadsheet, Upload } from 'lucide-react';
import type { CustomerImportRequestDto, CustomerImportResultDto, CustomerImportRowDto } from '@erp-platform/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  Input,
  Label,
  PageHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  toast,
} from '@erp-platform/ui';

import { ApiError, apiPost } from '../../../../lib/api-client';
import { downloadXlsx, readSpreadsheet } from '../../../../lib/xlsx';
import { normalizeForSearch } from '../../../../lib/search-normalize';

type Field = Exclude<keyof CustomerImportRowDto, 'rowNumber'>;

/** Import fields in template order, with the header spellings recognised automatically. */
const FIELDS: { field: Field; synonyms: string[] }[] = [
  { field: 'code', synonyms: ['الكود', 'كود العميل', 'رقم العميل', 'code'] },
  { field: 'name', synonyms: ['الاسم', 'اسم العميل', 'العميل', 'name', 'customer'] },
  { field: 'customerType', synonyms: ['النوع', 'نوع العميل', 'type'] },
  { field: 'contactPerson', synonyms: ['المسؤول', 'الشخص المسؤول', 'contact'] },
  { field: 'phone', synonyms: ['الموبايل', 'التليفون', 'الهاتف', 'phone', 'mobile'] },
  { field: 'email', synonyms: ['البريد', 'الايميل', 'email'] },
  { field: 'address', synonyms: ['العنوان', 'address'] },
  { field: 'taxNumber', synonyms: ['الرقم الضريبي', 'رقم التسجيل الضريبي', 'tax number'] },
  { field: 'group', synonyms: ['المجموعة', 'مجموعة العملاء', 'group'] },
  { field: 'salesRep', synonyms: ['المندوب', 'مندوب المبيعات', 'sales rep', 'rep'] },
  { field: 'priceList', synonyms: ['قائمة الأسعار', 'قائمة الاسعار', 'price list'] },
  { field: 'creditLimit', synonyms: ['حد الائتمان', 'الحد الائتماني', 'credit limit'] },
  { field: 'paymentTermsDays', synonyms: ['مدة السداد', 'أيام السداد', 'payment terms'] },
  { field: 'openingBalance', synonyms: ['رصيد أول المدة', 'الرصيد', 'الرصيد الافتتاحي', 'opening balance', 'balance'] },
  { field: 'isActive', synonyms: ['نشط', 'الحالة', 'active'] },
  { field: 'notes', synonyms: ['ملاحظات', 'notes'] },
];
const IGNORE = '__ignore__';

function guessField(header: string, taken: Set<Field>): Field | null {
  const key = normalizeForSearch(header);
  for (const { field, synonyms } of FIELDS) {
    if (!taken.has(field) && synonyms.some((synonym) => normalizeForSearch(synonym) === key)) return field;
  }
  return null;
}

/** استيراد العملاء من Excel (gap #89): template → upload → map columns → test → import. */
export function CustomerImportPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState('');
  const [header, setHeader] = useState<string[]>([]);
  const [body, setBody] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<(Field | null)[]>([]);
  const [mode, setMode] = useState<'create' | 'upsert'>('create');
  const [skipInvalid, setSkipInvalid] = useState(false);
  const [openingDate, setOpeningDate] = useState(`${new Date().getFullYear()}-01-01`);
  const [result, setResult] = useState<CustomerImportResultDto | null>(null);

  const run = useMutation({
    mutationFn: (input: CustomerImportRequestDto) => apiPost<CustomerImportResultDto>('/customers/import', input),
    onSuccess: (data) => {
      if (data.committed) void queryClient.invalidateQueries({ queryKey: ['customers'] });
    },
  });

  const mapsOpening = mapping.includes('openingBalance');
  const rows = useMemo<CustomerImportRowDto[]>(
    () =>
      body.map((cells, index) => {
        const row: CustomerImportRowDto = { rowNumber: index + 2 };
        mapping.forEach((field, column) => {
          if (field && cells[column]) row[field] = String(cells[column]);
        });
        return row;
      }),
    [body, mapping],
  );

  function downloadTemplate() {
    downloadXlsx(
      t('sales.customerImport.templateName'),
      FIELDS.map(({ synonyms }) => synonyms[0]!),
      [
        ['C-1001', 'سوبر ماركت النور', 'شركة', 'أحمد علي', '01001234567', '', 'شبرا - القاهرة', '', 'جملة', 'محمد حسن', 'قائمة الجملة', 50000, 30, 12500, 'نعم', ''],
        ['', 'محل الأمانة', 'فرد', '', '01112223334', '', 'المعادي', '', '', 'محمد حسن', '', '', 0, -350, 'نعم', 'له رصيد دائن'],
      ],
    );
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    try {
      const table = await readSpreadsheet(file);
      if (table.length < 2) {
        toast.error(t('inventory.import.emptyFile'));
        return;
      }
      const [first, ...rest] = table;
      const taken = new Set<Field>();
      const guessed = first!.map((cell) => {
        const field = guessField(cell, taken);
        if (field) taken.add(field);
        return field;
      });
      setFileName(file.name);
      setHeader(first!);
      setBody(rest);
      setMapping(guessed);
      setResult(null);
    } catch (err) {
      toast.error(err instanceof Error && err.message === 'old-xls' ? t('inventory.import.oldXls') : t('inventory.import.readError'));
    } finally {
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  async function submit(dryRun: boolean) {
    if (!mapping.includes('name') && !(mode === 'upsert' && mapping.includes('code'))) {
      toast.error(t('sales.customerImport.nameRequired'));
      return;
    }
    try {
      const data = await run.mutateAsync({ rows, mode, dryRun, skipInvalid, openingDate: mapsOpening ? openingDate : null });
      setResult(data);
      if (!dryRun && data.committed) toast.success(t('inventory.import.done', { created: data.created, updated: data.updated }));
      else if (!dryRun) toast.error(t('inventory.import.notCommitted'));
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('common.error'));
    }
  }

  const fieldLabel = (field: string) => t(`sales.customerImport.fields.${field}`);

  return (
    <div className="grid gap-6">
      <PageHeader
        title={t('sales.customerImport.title')}
        description={t('sales.customerImport.description')}
        actions={
          <Button variant="outline" onClick={downloadTemplate}>
            <Download />
            {t('inventory.import.template')}
          </Button>
        }
      />

      <Card>
        <CardContent className="flex flex-col items-center gap-3 p-8 text-center">
          <FileSpreadsheet className="size-8 text-muted-foreground" aria-hidden="true" />
          <p className="text-sm text-muted-foreground">{t('inventory.import.fileHint')}</p>
          <input
            ref={inputRef}
            type="file"
            accept=".xlsx,.csv,.tsv,.txt,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
            className="hidden"
            onChange={(e) => void onFile(e.target.files?.[0])}
          />
          <Button onClick={() => inputRef.current?.click()}>
            <Upload />
            {fileName ? t('inventory.import.changeFile') : t('inventory.import.chooseFile')}
          </Button>
          {fileName ? (
            <p className="text-sm">
              {fileName} — {t('inventory.import.rowsCount', { count: body.length })}
            </p>
          ) : null}
        </CardContent>
      </Card>

      {header.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('inventory.import.mappingTitle')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-6">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {header.map((title, column) => (
                <div key={`${title}-${column}`} className="grid gap-1.5">
                  <Label className="truncate" title={title}>
                    {title || t('inventory.import.column', { number: column + 1 })}
                    <span className="ms-2 text-xs font-normal text-muted-foreground">{body[0]?.[column] ? `(${body[0][column]})` : ''}</span>
                  </Label>
                  <Select
                    value={mapping[column] ?? IGNORE}
                    onValueChange={(value) => {
                      const next = mapping.map((field) => (field === value ? null : field));
                      next[column] = value === IGNORE ? null : (value as Field);
                      setMapping(next);
                      setResult(null);
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={IGNORE}>{t('inventory.import.ignore')}</SelectItem>
                      {FIELDS.map(({ field }) => (
                        <SelectItem key={field} value={field}>
                          {fieldLabel(field)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ))}
            </div>

            <div className="grid gap-4 border-t pt-4 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label>{t('inventory.import.mode')}</Label>
                <Select value={mode} onValueChange={(value) => setMode(value as typeof mode)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="create">{t('sales.customerImport.modes.create')}</SelectItem>
                    <SelectItem value="upsert">{t('sales.customerImport.modes.upsert')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {mapsOpening ? (
                <div className="grid gap-1.5">
                  <Label>{t('sales.customerImport.openingDate')}</Label>
                  <Input type="date" value={openingDate} onChange={(e) => setOpeningDate(e.target.value)} />
                  <p className="text-xs text-muted-foreground">{t('sales.customerImport.openingHint')}</p>
                </div>
              ) : null}
              <label className="flex items-center gap-2 text-sm sm:col-span-2">
                <Checkbox checked={skipInvalid} onCheckedChange={(checked) => setSkipInvalid(checked === true)} />
                {t('inventory.import.options.skipInvalid')}
              </label>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => submit(true)} disabled={run.isPending || rows.length === 0}>
                {t('inventory.import.test')}
              </Button>
              <Button
                onClick={() => submit(false)}
                disabled={run.isPending || rows.length === 0 || !result || !result.dryRun || (result.failed > 0 && !skipInvalid)}
                title={!result ? t('inventory.import.testFirst') : undefined}
              >
                {t('inventory.import.import', { count: rows.length })}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {result ? (
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">{result.dryRun ? t('inventory.import.testResult') : t('inventory.import.result')}</CardTitle>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge variant="success">{t('inventory.import.createdCount', { count: result.created })}</Badge>
              <Badge variant="info">{t('inventory.import.updatedCount', { count: result.updated })}</Badge>
              <Badge variant={result.failed ? 'danger' : 'neutral'}>{t('inventory.import.failedCount', { count: result.failed })}</Badge>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            <div className="max-h-[60vh] overflow-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-20">{t('inventory.import.row')}</TableHead>
                    <TableHead>{fieldLabel('code')}</TableHead>
                    <TableHead>{fieldLabel('name')}</TableHead>
                    <TableHead>{t('inventory.import.status')}</TableHead>
                    <TableHead>{t('inventory.import.error')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {result.rows.slice(0, 1000).map((row) => (
                    <TableRow key={row.rowNumber}>
                      <TableCell>{row.rowNumber}</TableCell>
                      <TableCell dir="ltr" className="text-end">
                        {row.code ?? (row.status === 'create' ? t('inventory.import.autoCode') : '')}
                      </TableCell>
                      <TableCell>{row.name ?? ''}</TableCell>
                      <TableCell>
                        <Badge variant={row.status === 'error' ? 'danger' : row.status === 'update' ? 'info' : 'success'}>
                          {t(`inventory.import.statuses.${row.status}`)}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-sm text-destructive">
                        {row.errors.map((error) => (error.field ? `${fieldLabel(error.field)}: ${error.message}` : error.message)).join('؛ ')}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
