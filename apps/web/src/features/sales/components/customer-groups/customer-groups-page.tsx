import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { MoreHorizontal, Plus, Users } from 'lucide-react';
import type { CustomerGroupDto } from '@erp-platform/contracts';
import {
  Badge,
  Button,
  Can,
  Card,
  CardContent,
  Checkbox,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyState,
  Input,
  PageHeader,
  Skeleton,
  toast,
} from '@erp-platform/ui';

import { useCustomerGroups, useDeleteCustomerGroup, useSaveCustomerGroup } from '../../api/customer-groups/queries';
import { ApiError } from '../../../../lib/api-client';
import { SALES } from '../../../../lib/permissions';
import { confirmDialog } from '../../../../components/feedback/confirm-dialog';
import { OptionalAccountField } from '../../../accounting/components/optional-account-field';

const ASSET_TYPES = ['asset'] as const;

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

/**
 * مجموعات العملاء (migration 0135): a group may have its own receivables account — its customers'
 * invoices, receipts and refunds then post there instead of the default customers account.
 */
export function CustomerGroupsPage() {
  const { t } = useTranslation();
  const { data: groups, isLoading } = useCustomerGroups();
  const remove = useDeleteCustomerGroup();
  const [editing, setEditing] = useState<CustomerGroupDto | 'new' | null>(null);

  async function onDelete(group: CustomerGroupDto) {
    if (!(await confirmDialog(t('customerGroups.deleteConfirm', { name: group.name }), { tone: 'danger' }))) return;
    try {
      await remove.mutateAsync(group.id);
      toast.success(t('customerGroups.deleted'));
    } catch (err) {
      toast.error(errorMessage(err, t('common.error')));
    }
  }

  return (
    <div className="grid gap-6">
      <PageHeader
        title={t('customerGroups.title')}
        description={t('customerGroups.description')}
        actions={
          <Can permission={SALES.settingsManage}>
            <Button onClick={() => setEditing('new')}>
              <Plus />
              {t('customerGroups.new')}
            </Button>
          </Can>
        }
      />
      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <Skeleton className="m-5 h-32" />
          ) : (groups ?? []).length === 0 ? (
            <EmptyState icon={<Users />} title={t('customerGroups.empty')} />
          ) : (
            <ul className="divide-y">
              {(groups ?? []).map((group) => (
                <li key={group.id} className="flex flex-wrap items-center gap-2 px-5 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{group.name}</div>
                    <div className="truncate text-xs text-muted-foreground">
                      {group.receivableAccountName ?? t('customerGroups.defaultAccount')} ·{' '}
                      {t('customerGroups.customerCount', { count: group.customerCount })}
                    </div>
                  </div>
                  {!group.isActive ? <Badge variant="neutral">{t('common.inactive')}</Badge> : null}
                  <Can permission={SALES.settingsManage}>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon-sm" aria-label={t('common.actions')}>
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => setEditing(group)}>{t('common.edit')}</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => onDelete(group)}>{t('common.delete')}</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </Can>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing === 'new' ? t('customerGroups.new') : t('customerGroups.edit')}</DialogTitle>
          </DialogHeader>
          {editing !== null ? (
            <CustomerGroupForm
              key={editing === 'new' ? 'new' : editing.id}
              group={editing === 'new' ? null : editing}
              onDone={() => setEditing(null)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function CustomerGroupForm({ group, onDone }: { group: CustomerGroupDto | null; onDone: () => void }) {
  const { t } = useTranslation();
  const save = useSaveCustomerGroup();
  const [name, setName] = useState(group?.name ?? '');
  const [receivableAccountId, setReceivableAccountId] = useState<string | null>(group?.receivableAccountId ?? null);
  const [isActive, setIsActive] = useState(group?.isActive ?? true);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    try {
      await save.mutateAsync({ id: group?.id, input: { name: name.trim(), receivableAccountId, isActive } });
      toast.success(t('customerGroups.saved'));
      onDone();
    } catch (err) {
      toast.error(errorMessage(err, t('common.error')));
    }
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4">
      <div className="grid gap-1.5">
        <label className="text-sm font-medium" htmlFor="customer-group-name">
          {t('customerGroups.name')}
        </label>
        <Input id="customer-group-name" value={name} autoFocus onChange={(e) => setName(e.target.value)} />
      </div>
      <OptionalAccountField
        label={t('customerGroups.receivableAccount')}
        hint={t('customerGroups.receivableAccountHint')}
        value={receivableAccountId}
        onChange={setReceivableAccountId}
        types={ASSET_TYPES}
      />
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={isActive} onCheckedChange={(checked) => setIsActive(checked === true)} />
        {t('common.active')}
      </label>
      <Button type="submit" disabled={save.isPending || !name.trim()}>
        {t('common.save')}
      </Button>
    </form>
  );
}
