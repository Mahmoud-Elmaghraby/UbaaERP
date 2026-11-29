import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Can,
  Checkbox,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  toast,
} from '@erp-platform/ui';

import { useBranches } from '../settings/queries';
import { useTreasuryTransferTargets } from '../treasury/api/queries';
import {
  useSetUserBranchAccess,
  useSetUserManager,
  useSetUserTreasuryAccess,
  useUserBranchAccess,
  useUserManager,
  useUserTreasuryAccess,
  useUsers,
} from './queries';
import { ApiError } from '../../lib/api-client';
import { SectionCard } from '../../components/document/document-layout';

const NO_MANAGER = '__no_manager__';

/**
 * Branch access and direct manager (approval chain) of one user, as sections of the user page.
 * Both endpoints are UsersController's /:id/branch-access and /:id/manager.
 */
export function BranchAccessSection({ userId }: { userId: string }) {
  const { t } = useTranslation();
  const { data: branches, isLoading: branchesLoading } = useBranches();
  const { data: access, isLoading: accessLoading } = useUserBranchAccess(userId);
  const setBranchAccess = useSetUserBranchAccess(userId);
  const [selected, setSelected] = useState<string[]>([]);

  useEffect(() => {
    setSelected(access?.branchIds ?? []);
  }, [access]);

  function toggle(branchId: string, checked: boolean) {
    setSelected((prev) => (checked ? [...prev, branchId] : prev.filter((id) => id !== branchId)));
  }

  async function save() {
    try {
      await setBranchAccess.mutateAsync({ branchIds: selected });
      toast.success(t('users.accessSaveSuccess'));
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('users.accessSaveError'));
    }
  }

  const isLoading = branchesLoading || accessLoading;

  return (
    <SectionCard title={t('users.branchAccess')} description={t('users.branchAccessHint')}>
      <div className="grid gap-3 pt-4">
      {isLoading ? (
        <Skeleton className="h-20 w-full" />
      ) : (
        <div className="grid gap-2 rounded-md border p-3">
          {(branches ?? []).map((branch) => (
            <label key={branch.id} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={selected.includes(branch.id)}
                onCheckedChange={(checked) => toggle(branch.id, checked === true)}
              />
              <span>{branch.name}</span>
            </label>
          ))}
          {(branches ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('common.noResults')}</p>
          ) : null}
        </div>
      )}
      <Can permission="users.manage">
        <Button
          size="sm"
          onClick={save}
          disabled={setBranchAccess.isPending || isLoading}
          className="justify-self-start"
        >
          {t('common.save')}
        </Button>
      </Can>
      </div>
    </SectionCard>
  );
}

const NO_DEFAULT = '__no_default__';
type Rights = { canDeposit: boolean; canWithdraw: boolean };

/**
 * The treasuries this user may receive money into / pay out of, and their own default box (migration
 * 0155, gaps #101 / #104 — like Daftra's Deposit / Withdraw permission per treasury). Nothing ticked =
 * every treasury of the user's branches. Applies at once, no new login needed.
 */
export function TreasuryAccessSection({ userId }: { userId: string }) {
  const { t } = useTranslation();
  const { data: treasuries, isLoading: treasuriesLoading } = useTreasuryTransferTargets();
  const { data: access, isLoading: accessLoading } = useUserTreasuryAccess(userId);
  const setAccess = useSetUserTreasuryAccess(userId);
  const [rights, setRights] = useState<Record<string, Rights>>({});
  const [defaultId, setDefaultId] = useState<string>(NO_DEFAULT);

  useEffect(() => {
    setRights(Object.fromEntries((access?.treasuries ?? []).map((r) => [r.treasuryId, { canDeposit: r.canDeposit, canWithdraw: r.canWithdraw }])));
    setDefaultId(access?.defaultTreasuryId ?? NO_DEFAULT);
  }, [access]);

  function toggle(treasuryId: string, key: keyof Rights, checked: boolean) {
    setRights((prev) => {
      const current = prev[treasuryId] ?? { canDeposit: false, canWithdraw: false };
      return { ...prev, [treasuryId]: { ...current, [key]: checked } };
    });
  }

  const granted = Object.entries(rights).filter(([, r]) => r.canDeposit || r.canWithdraw);
  const defaultChoices = (treasuries ?? []).filter((tr) => granted.length === 0 || granted.some(([id]) => id === tr.id));

  async function save() {
    try {
      await setAccess.mutateAsync({
        treasuries: granted.map(([treasuryId, r]) => ({ treasuryId, ...r })),
        defaultTreasuryId: defaultId === NO_DEFAULT ? null : defaultId,
      });
      toast.success(t('users.accessSaveSuccess'));
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('users.accessSaveError'));
    }
  }

  const isLoading = treasuriesLoading || accessLoading;

  return (
    <SectionCard title={t('users.treasuryAccess.title')} description={t('users.treasuryAccess.hint')}>
      <div className="grid gap-3 pt-4">
        {isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : (
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 text-start font-medium">{t('users.treasuryAccess.treasury')}</th>
                  <th className="px-3 py-2 text-center font-medium">{t('users.treasuryAccess.deposit')}</th>
                  <th className="px-3 py-2 text-center font-medium">{t('users.treasuryAccess.withdraw')}</th>
                </tr>
              </thead>
              <tbody>
                {(treasuries ?? []).map((tr) => (
                  <tr key={tr.id} className="border-t">
                    <td className="px-3 py-2">
                      <span className="font-medium">{tr.name}</span>
                      <span className="text-muted-foreground">
                        {' '}
                        · {t(`treasury.kinds.${tr.kind}`)} · {tr.branchName}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-center">
                      <Checkbox
                        aria-label={t('users.treasuryAccess.deposit')}
                        checked={rights[tr.id]?.canDeposit ?? false}
                        onCheckedChange={(checked) => toggle(tr.id, 'canDeposit', checked === true)}
                      />
                    </td>
                    <td className="px-3 py-2 text-center">
                      <Checkbox
                        aria-label={t('users.treasuryAccess.withdraw')}
                        checked={rights[tr.id]?.canWithdraw ?? false}
                        onCheckedChange={(checked) => toggle(tr.id, 'canWithdraw', checked === true)}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          {granted.length === 0 ? t('users.treasuryAccess.allOfBranches') : t('users.treasuryAccess.onlyTicked', { count: granted.length })}
        </p>
        <div className="grid gap-2">
          <span className="text-sm font-medium">{t('users.treasuryAccess.default')}</span>
          <Select value={defaultId} onValueChange={setDefaultId}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_DEFAULT}>{t('users.treasuryAccess.branchDefault')}</SelectItem>
              {defaultChoices.map((tr) => (
                <SelectItem key={tr.id} value={tr.id}>
                  {tr.name} · {tr.branchName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Can permission="users.manage">
          <Button size="sm" onClick={save} disabled={setAccess.isPending || isLoading} className="justify-self-start">
            {t('common.save')}
          </Button>
        </Can>
      </div>
    </SectionCard>
  );
}

export function ManagerSection({ userId }: { userId: string }) {
  const { t } = useTranslation();
  const { data: users } = useUsers();
  const { data: manager, isLoading } = useUserManager(userId);
  const setManager = useSetUserManager(userId);
  const [managerId, setManagerId] = useState<string>(NO_MANAGER);

  useEffect(() => {
    setManagerId(manager?.managerId ?? NO_MANAGER);
  }, [manager]);

  async function save() {
    try {
      await setManager.mutateAsync({ managerId: managerId === NO_MANAGER ? null : managerId });
      toast.success(t('users.managerSaveSuccess'));
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('users.managerSaveError'));
    }
  }

  const candidates = (users ?? []).filter((candidate) => candidate.id !== userId);

  return (
    <SectionCard title={t('users.manager')} description={t('users.managerHint')}>
      <div className="grid gap-3 pt-4">
      {isLoading ? (
        <Skeleton className="h-9 w-full" />
      ) : (
        <Select value={managerId} onValueChange={setManagerId}>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_MANAGER}>{t('users.noManager')}</SelectItem>
            {candidates.map((candidate) => (
              <SelectItem key={candidate.id} value={candidate.id}>
                {candidate.fullName}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <Can permission="users.manage">
        <Button
          size="sm"
          onClick={save}
          disabled={setManager.isPending || isLoading}
          className="justify-self-start"
        >
          {t('common.save')}
        </Button>
      </Can>
      </div>
    </SectionCard>
  );
}
