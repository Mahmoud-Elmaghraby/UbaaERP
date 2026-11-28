import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { cn } from '@erp-platform/ui';

import { formatAmount } from '../../lib/money';
import { formatDate, formatDateTime } from '../../lib/format-date';

/** One changed field, as the API's audit trail records it (gap #58). */
export interface AuditFieldChange {
  field: string;
  from?: unknown;
  to?: unknown;
  fromLabel?: string | null;
  toLabel?: string | null;
}

interface AuditChildChange {
  name: string;
  key: AuditFieldChange[];
  change: 'added' | 'removed' | 'changed';
  fields: AuditFieldChange[];
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const MINOR_UNITS = /^-?\d+$/;

function isAmountField(field: string): boolean {
  return field === 'amount' || field.endsWith('_amount') || field.endsWith('_minor');
}

/** "حد الائتمان", or "حقل إضافي: color" for one custom field. */
export function auditFieldLabel(t: TFunction, field: string): string {
  if (field.startsWith('custom_fields.')) return t('audit.change.customField', { key: field.slice('custom_fields.'.length) });
  if (field.startsWith('attributes.')) return `${t('audit.fields.attributes')}: ${field.slice('attributes.'.length)}`;
  return t(`audit.fields.${field}`, { defaultValue: field });
}

/** A value in words: a reference's name, an amount in pounds, a date, yes / no, a translated status… */
export function auditValueText(t: TFunction, field: string, value: unknown, label?: string | null): string {
  if (label) return label;
  if (value === null || value === undefined || value === '') return t('audit.change.empty');
  if (typeof value === 'boolean') return t(`audit.values.${value}`);
  if (Array.isArray(value)) {
    const permissions = field.startsWith('permissions_');
    return value
      .map((item) => (permissions ? t(`roles.permissionLabels.${String(item).replace(/\./g, '__')}`, { defaultValue: String(item) }) : String(item)))
      .join('، ');
  }
  if (typeof value === 'object') return JSON.stringify(value);
  const text = String(value);
  if (isAmountField(field) && MINOR_UNITS.test(text)) return formatAmount(text);
  if (DATE.test(text)) return formatDate(text);
  if (DATE_TIME.test(text)) return formatDateTime(text);
  return t(`audit.values.${text}`, { defaultValue: text });
}

function FieldLine({ change }: { change: AuditFieldChange }) {
  const { t } = useTranslation();
  const hasFrom = change.from !== undefined;
  const hasTo = change.to !== undefined;
  return (
    <li className="flex flex-wrap items-baseline gap-x-1.5">
      <span className="text-muted-foreground">{auditFieldLabel(t, change.field)}:</span>
      {hasFrom ? (
        <span className={cn('font-medium', hasTo && 'text-muted-foreground line-through decoration-1')} dir="auto">
          {auditValueText(t, change.field, change.from, change.fromLabel)}
        </span>
      ) : null}
      {hasFrom && hasTo ? <span aria-hidden="true">←</span> : null}
      {hasTo ? (
        <span className="font-medium" dir="auto">
          {auditValueText(t, change.field, change.to, change.toLabel)}
        </span>
      ) : null}
    </li>
  );
}

/**
 * What an audit entry changed: each field from → to, child rows (price-list items, installments…) added / removed /
 * changed, or — for entries written before field tracking — the values that were sent. Renders nothing when the
 * entry carries no details.
 */
export function AuditChangeList({ metadata, limit, className }: { metadata: Record<string, unknown> | undefined; limit?: number; className?: string }) {
  const { t } = useTranslation();
  const fields = Array.isArray(metadata?.fields) ? (metadata!.fields as AuditFieldChange[]) : [];
  const children = Array.isArray(metadata?.children) ? (metadata!.children as AuditChildChange[]) : [];
  const legacy = metadata?.changes && typeof metadata.changes === 'object' && !Array.isArray(metadata.changes) ? (metadata.changes as Record<string, unknown>) : null;
  const legacyFields: AuditFieldChange[] = legacy ? Object.entries(legacy).map(([field, to]) => ({ field, to })) : [];

  const all = [...fields, ...legacyFields];
  const total = all.length + children.length;
  if (total === 0) return null;
  const max = limit ?? total;
  const shownFields = all.slice(0, max);
  const shownChildren = children.slice(0, Math.max(0, max - shownFields.length));
  const hidden = total - shownFields.length - shownChildren.length;

  return (
    <ul className={cn('flex flex-col gap-1 text-xs', className)}>
      {shownFields.map((change, index) => (
        <FieldLine key={`${change.field}-${index}`} change={change} />
      ))}
      {shownChildren.map((child, index) => {
        const identity = child.key
          .filter((part) => part.to !== null && part.to !== undefined)
          .map((part) => auditValueText(t, part.field, part.to, part.toLabel))
          .join(' · ');
        return (
          <li key={`${child.name}-${index}`} className="flex flex-col gap-0.5">
            <span>
              <span className="text-muted-foreground">{t(`audit.children.${child.name}`, { defaultValue: child.name })}</span>{' '}
              <span className="font-medium" dir="auto">
                {identity}
              </span>{' '}
              <span className={cn(child.change === 'removed' ? 'text-danger' : child.change === 'added' ? 'text-success' : 'text-muted-foreground')}>
                ({t(`audit.change.${child.change}`)})
              </span>
            </span>
            {child.fields.length > 0 ? (
              <ul className="flex flex-col gap-0.5 ps-3">
                {child.fields.map((change, fieldIndex) => (
                  <FieldLine key={`${change.field}-${fieldIndex}`} change={change} />
                ))}
              </ul>
            ) : null}
          </li>
        );
      })}
      {hidden > 0 ? <li className="text-muted-foreground">{t('audit.change.more', { count: hidden })}</li> : null}
    </ul>
  );
}

/** Whether an audit entry has anything for AuditChangeList to show. */
export function hasAuditChanges(metadata: Record<string, unknown> | undefined): boolean {
  if (!metadata) return false;
  if (Array.isArray(metadata.fields) && metadata.fields.length > 0) return true;
  if (Array.isArray(metadata.children) && metadata.children.length > 0) return true;
  return Boolean(metadata.changes && typeof metadata.changes === 'object' && Object.keys(metadata.changes).length > 0);
}

/** The same changes as one line of text, for the Excel export: "حد الائتمان: 5,000.00 ← 10,000.00؛ …". */
export function auditChangesText(t: TFunction, metadata: Record<string, unknown> | undefined): string {
  const fields = Array.isArray(metadata?.fields) ? (metadata!.fields as AuditFieldChange[]) : [];
  const children = Array.isArray(metadata?.children) ? (metadata!.children as AuditChildChange[]) : [];
  const legacy = metadata?.changes && typeof metadata.changes === 'object' && !Array.isArray(metadata.changes) ? (metadata.changes as Record<string, unknown>) : {};
  const line = (change: AuditFieldChange) => {
    const from = change.from !== undefined ? auditValueText(t, change.field, change.from, change.fromLabel) : null;
    const to = change.to !== undefined ? auditValueText(t, change.field, change.to, change.toLabel) : null;
    return `${auditFieldLabel(t, change.field)}: ${[from, to].filter((v) => v !== null).join(' ← ')}`;
  };
  const parts = [
    ...fields.map(line),
    ...Object.entries(legacy).map(([field, to]) => line({ field, to })),
    ...children.map((child) => {
      const identity = child.key.filter((k) => k.to != null).map((k) => auditValueText(t, k.field, k.to, k.toLabel)).join(' · ');
      const inner = child.fields.map(line).join('، ');
      return `${t(`audit.children.${child.name}`, { defaultValue: child.name })} ${identity} (${t(`audit.change.${child.change}`)})${inner ? `: ${inner}` : ''}`;
    }),
  ];
  return parts.join('؛ ');
}

