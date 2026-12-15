import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import type { SalesRepDto, UserDto } from "@erp-platform/contracts";
import {
  Badge,
  Button,
  Can,
  Checkbox,
  DataTable,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  PageHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toast,
  useFeatureChecker,
  useHasPermission,
} from "@erp-platform/ui";
import { Plus } from "lucide-react";

import { ApiError, apiGet } from "../../../../lib/api-client";
import { confirmDialog } from "../../../../components/feedback/confirm-dialog";
import {
  useDeleteSalesRep,
  useSalesReps,
  useSaveSalesRep,
} from "../../api/sales-reps/queries";
import { HR, SALES } from "../../../../lib/permissions";
import { useEmployees } from "../../../hr/api/queries";
import { useCommissionPlans } from "../../api/sales-reps/commissions";
import { useWarehouses } from "../../../inventory/api/warehouses/queries";

const NONE = "__none__";

/** المندوبين — sales representatives a sale counts for. */
export function SalesRepsPage() {
  const { t } = useTranslation();
  const { data: reps, isLoading } = useSalesReps();
  const [editing, setEditing] = useState<SalesRepDto | "new" | null>(null);

  const columns = useMemo<ColumnDef<SalesRepDto>[]>(
    () => [
      {
        accessorKey: "code",
        header: t("salesReps.code"),
        cell: ({ row }) => (
          <span className="tabular-nums text-muted-foreground">
            {row.original.code}
          </span>
        ),
      },
      {
        accessorKey: "name",
        header: t("salesReps.name"),
        cell: ({ row }) => (
          <span className="font-medium">{row.original.name}</span>
        ),
      },
      {
        id: "phone",
        header: t("salesReps.phone"),
        accessorFn: (row) => row.phone ?? "",
        cell: ({ row }) =>
          row.original.phone ? (
            <span dir="ltr">{row.original.phone}</span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        id: "user",
        header: t("salesReps.user"),
        accessorFn: (row) => row.userName ?? "",
        cell: ({ row }) =>
          row.original.userName ? (
            <span className="inline-flex items-center gap-1.5">
              {row.original.userName}
              {row.original.userHasBox ? null : (
                <Badge variant="warning" title={t("salesReps.noBoxHint")}>
                  {t("salesReps.noBox")}
                </Badge>
              )}
            </span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        id: "commission",
        header: t("salesReps.commission"),
        accessorFn: (row) => row.commissionPlanName ?? "",
        cell: ({ row }) =>
          row.original.commissionPlanName ?? (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        id: "van",
        header: t("salesReps.van"),
        accessorFn: (row) => row.vanWarehouseName ?? "",
        cell: ({ row }) =>
          row.original.vanWarehouseName ?? (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        id: "isActive",
        header: t("common.status"),
        cell: ({ row }) => (
          <Badge variant={row.original.isActive ? "success" : "neutral"} dot>
            {row.original.isActive ? t("common.active") : t("common.inactive")}
          </Badge>
        ),
      },
    ],
    [t],
  );

  return (
    <div className="grid gap-5">
      <PageHeader
        title={t("salesReps.title")}
        description={t("salesReps.subtitle")}
        actions={
          <Can permission={SALES.settingsManage}>
            <Button onClick={() => setEditing("new")}>
              <Plus className="me-1 h-4 w-4" />
              {t("salesReps.add")}
            </Button>
          </Can>
        }
      />
      <DataTable
        columns={columns}
        data={reps ?? []}
        isLoading={isLoading}
        searchable
        searchPlaceholder={t("salesReps.search")}
        onRowClick={(rep) => setEditing(rep)}
      />
      <SalesRepDialog value={editing} onClose={() => setEditing(null)} />
    </div>
  );
}

function SalesRepDialog({
  value,
  onClose,
}: {
  value: SalesRepDto | "new" | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const save = useSaveSalesRep();
  const remove = useDeleteSalesRep();
  // The user list is an admin endpoint — only asked for when the viewer may read it.
  const canListUsers = useHasPermission("users.manage");
  const { data: users } = useQuery({
    queryKey: ["users"],
    queryFn: () => apiGet<UserDto[]>("/users"),
    enabled: canListUsers && value !== null,
  });
  // Optional link to an HR employee — offered only when HR is on and the viewer may see employees.
  const hasFeature = useFeatureChecker();
  const canViewEmployees = useHasPermission(HR.employeesView);
  const canLinkEmployee = hasFeature("hr") && canViewEmployees;
  const { data: employees } = useEmployees(
    { status: "active" },
    canLinkEmployee && value !== null,
  );
  // Commission plans (migration 0157) — listed for whoever may set the reps up.
  const { data: plans } = useCommissionPlans(value !== null);
  // The rep's van (migration 0158) — only while the vans switch is on.
  const vansOn = hasFeature("sales.vans");
  const { data: warehouses } = useWarehouses();
  const { data: allReps } = useSalesReps();
  const existing = value && value !== "new" ? value : null;
  const blank = {
    code: "",
    name: "",
    phone: "",
    userId: "",
    employeeId: "",
    planId: "",
    vanId: "",
    isActive: true,
  };
  const [form, setForm] = useState(blank);
  const [openedFor, setOpenedFor] = useState<typeof value>(null);
  if (value !== openedFor) {
    setOpenedFor(value);
    setForm(
      existing
        ? {
            code: existing.code,
            name: existing.name,
            phone: existing.phone ?? "",
            userId: existing.userId ?? "",
            employeeId: existing.employeeId ?? "",
            planId: existing.commissionPlanId ?? "",
            vanId: existing.vanWarehouseId ?? "",
            isActive: existing.isActive,
          }
        : blank,
    );
  }
  const planOptions = (plans ?? [])
    .filter((p) => p.isActive || p.id === existing?.commissionPlanId)
    .map((p) => ({ id: p.id, name: p.name }));
  if (
    existing?.commissionPlanId &&
    !planOptions.some((p) => p.id === existing.commissionPlanId)
  ) {
    planOptions.unshift({
      id: existing.commissionPlanId,
      name: existing.commissionPlanName ?? existing.commissionPlanId,
    });
  }
  // Vans nobody else holds (one rep per van).
  const heldVans = new Set(
    (allReps ?? [])
      .filter((r) => r.id !== existing?.id && r.vanWarehouseId)
      .map((r) => r.vanWarehouseId as string),
  );
  const vanOptions = (warehouses ?? [])
    .filter((w) => w.kind === "van" && !heldVans.has(w.id))
    .map((w) => ({ id: w.id, name: w.name }));
  if (
    existing?.vanWarehouseId &&
    !vanOptions.some((v) => v.id === existing.vanWarehouseId)
  ) {
    vanOptions.unshift({
      id: existing.vanWarehouseId,
      name: existing.vanWarehouseName ?? existing.vanWarehouseId,
    });
  }
  const userOptions = (users ?? []).map((u) => ({
    id: u.id,
    name: u.fullName,
  }));
  if (existing?.userId && !userOptions.some((u) => u.id === existing.userId)) {
    userOptions.unshift({
      id: existing.userId,
      name: existing.userName ?? existing.userId,
    });
  }
  const employeeOptions = (employees ?? []).map((e) => ({
    id: e.id,
    name: `${e.code} — ${e.fullName}`,
    fullName: e.fullName,
    phone: e.phone,
  }));
  if (
    existing?.employeeId &&
    !employeeOptions.some((e) => e.id === existing.employeeId)
  ) {
    const name = existing.employeeName ?? existing.employeeId;
    employeeOptions.unshift({
      id: existing.employeeId,
      name,
      fullName: name,
      phone: null,
    });
  }
  function pickEmployee(id: string) {
    if (id === NONE) return setForm({ ...form, employeeId: "" });
    const employee = employeeOptions.find((e) => e.id === id);
    // Name and phone come from the employee record; both stay editable.
    setForm({
      ...form,
      employeeId: id,
      name: employee?.fullName ?? form.name,
      phone: form.phone.trim() ? form.phone : (employee?.phone ?? ""),
    });
  }

  async function submit() {
    try {
      await save.mutateAsync({
        id: existing?.id,
        input: {
          code: form.code,
          name: form.name,
          phone: form.phone.trim() || null,
          userId: form.userId || null,
          employeeId: form.employeeId || null,
          commissionPlanId: form.planId || null,
          ...(vansOn || existing?.vanWarehouseId
            ? { vanWarehouseId: form.vanId || null }
            : {}),
          isActive: form.isActive,
        },
      });
      toast.success(t("salesReps.saved"));
      onClose();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t("common.error"));
    }
  }

  async function onDelete() {
    if (
      !existing ||
      !(await confirmDialog(t("salesReps.deleteConfirm"), { tone: "danger" }))
    )
      return;
    try {
      await remove.mutateAsync(existing.id);
      toast.success(t("salesReps.deleted"));
      onClose();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t("common.error"));
    }
  }

  return (
    <Dialog open={value !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {existing ? t("salesReps.edit") : t("salesReps.add")}
          </DialogTitle>
        </DialogHeader>
        <div className="grid gap-4">
          {canLinkEmployee || existing?.employeeId ? (
            <div className="grid gap-1.5">
              <Label>{t("salesReps.employee")}</Label>
              <Select
                value={form.employeeId || NONE}
                onValueChange={pickEmployee}
                disabled={!canLinkEmployee}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>
                    {t("salesReps.noEmployee")}
                  </SelectItem>
                  {employeeOptions.map((e) => (
                    <SelectItem key={e.id} value={e.id}>
                      {e.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {t("salesReps.employeeHint")}
              </p>
            </div>
          ) : null}
          <div className="grid grid-cols-3 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="rep-code">{t("salesReps.code")}</Label>
              <Input
                id="rep-code"
                dir="ltr"
                value={form.code}
                onChange={(e) => setForm({ ...form, code: e.target.value })}
              />
            </div>
            <div className="col-span-2 grid gap-1.5">
              <Label htmlFor="rep-name">{t("salesReps.name")}</Label>
              <Input
                id="rep-name"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="rep-phone">{t("salesReps.phone")}</Label>
              <Input
                id="rep-phone"
                dir="ltr"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
              />
            </div>
            <div className="grid gap-1.5">
              <Label>{t("salesReps.commission")}</Label>
              <Select
                value={form.planId || NONE}
                onValueChange={(id) =>
                  setForm({ ...form, planId: id === NONE ? "" : id })
                }
              >
                <SelectTrigger aria-label={t("salesReps.commission")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>{t("salesReps.noPlan")}</SelectItem>
                  {planOptions.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {t("salesReps.planHint")}
              </p>
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label>{t("salesReps.user")}</Label>
            <Select
              value={form.userId || NONE}
              onValueChange={(id) =>
                setForm({ ...form, userId: id === NONE ? "" : id })
              }
              disabled={!canListUsers && !existing?.userId}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>{t("salesReps.noUser")}</SelectItem>
                {userOptions.map((u) => (
                  <SelectItem key={u.id} value={u.id}>
                    {u.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {t("salesReps.userHint")}
            </p>
          </div>
          {vansOn || existing?.vanWarehouseId ? (
            <div className="grid gap-1.5">
              <Label>{t("salesReps.van")}</Label>
              <Select
                value={form.vanId || NONE}
                onValueChange={(id) =>
                  setForm({ ...form, vanId: id === NONE ? "" : id })
                }
              >
                <SelectTrigger aria-label={t("salesReps.van")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>{t("salesReps.noVan")}</SelectItem>
                  {vanOptions.map((v) => (
                    <SelectItem key={v.id} value={v.id}>
                      {v.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {t("salesReps.vanHint")}
              </p>
            </div>
          ) : null}
          {existing ? (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={form.isActive}
                onCheckedChange={(v) =>
                  setForm({ ...form, isActive: v === true })
                }
              />
              {t("common.active")}
            </label>
          ) : null}
          <div className="flex items-center justify-between gap-2">
            <div>
              {existing ? (
                <Can permission={SALES.settingsManage}>
                  <Button
                    variant="ghost"
                    className="text-destructive"
                    onClick={onDelete}
                    disabled={remove.isPending}
                  >
                    {t("common.delete")}
                  </Button>
                </Can>
              ) : null}
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={onClose}>
                {t("common.cancel")}
              </Button>
              <Can permission={SALES.settingsManage}>
                <Button
                  onClick={submit}
                  disabled={
                    save.isPending ||
                    !form.code.trim() ||
                    !form.name.trim()
                  }
                >
                  {t("common.save")}
                </Button>
              </Can>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
