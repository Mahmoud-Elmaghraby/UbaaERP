import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@erp-platform/ui';

const ALL = '__all__';

/**
 * A list toolbar filter (gap #59): "all …" or one option, e.g. a van, a warehouse or a treasury of a server-paged
 * list. The value lives in the page's URL (ServerDocumentList's `toolbarExtra` / `update`).
 */
export function SelectFilter({
  value,
  onChange,
  options,
  allLabel,
  label,
  className = 'w-44',
}: {
  value: string | null;
  onChange: (value: string | null) => void;
  options: readonly { id: string; name: string }[];
  allLabel: string;
  /** Accessible name of the box. */
  label: string;
  className?: string;
}) {
  return (
    <Select value={value ?? ALL} onValueChange={(v) => onChange(v === ALL ? null : v)}>
      <SelectTrigger className={`h-9 ${className}`} aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>{allLabel}</SelectItem>
        {options.map((option) => (
          <SelectItem key={option.id} value={option.id}>
            {option.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
