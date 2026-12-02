import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { SelectFilter } from '../../../components/list/select-filter';
import { useDepartments, useEmployees } from '../api/queries';

/** URL params of the HR lists' employee / department filters (gap #59). */
export const HR_FILTER_KEYS = ['employee', 'department'] as const;

/** The API query of those filters. */
export function hrFilterQuery(params: URLSearchParams) {
  return { employeeId: params.get('employee') ?? undefined, departmentId: params.get('department') ?? undefined };
}

/** "كل الإدارات / كل الموظفين" boxes of a server-paged HR list; the values live in the page's URL. */
export function HrListFilters({ params, update }: { params: URLSearchParams; update: (changes: Record<string, string | null>) => void }) {
  const { t } = useTranslation();
  const { data: departments = [] } = useDepartments();
  const { data: employees = [] } = useEmployees();
  const employeeOptions = useMemo(() => employees.map((e) => ({ id: e.id, name: `${e.fullName} · ${e.code}` })), [employees]);
  return (
    <>
      <SelectFilter
        value={params.get('department')}
        onChange={(department) => update({ department })}
        options={departments}
        allLabel={t('hr.employees.allDepartments')}
        label={t('hr.employees.department')}
        className="w-44"
      />
      <SelectFilter
        value={params.get('employee')}
        onChange={(employee) => update({ employee })}
        options={employeeOptions}
        allLabel={t('hr.allEmployees')}
        label={t('hr.attendance.employee')}
        className="w-52"
      />
    </>
  );
}
