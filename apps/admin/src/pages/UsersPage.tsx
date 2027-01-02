import { useId, useState, type ReactNode } from "react";
import { Outlet } from "react-router";
import { PlansLink } from "@/components/PlansLink";
import { SkeletonTable } from "@/components/ui/skeleton";
import { MEMBERS_LIMIT_MESSAGE, isMembersLimit } from "@/lib/members";
import { toast } from "sonner";
import { MEMBER_PAGE_SIZE, type Member, type Role } from "@menucito/shared";
import { Notice } from "@/components/AuthLayout";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { PageTabs } from "@/components/PageTabs";
import { QueryError } from "@/components/QueryError";
import { ChangePasswordDialog } from "@/components/users/ChangePasswordDialog";
import { MemberAccessDialog } from "@/components/users/MemberAccessDialog";
import { MemberFormDialog } from "@/components/users/MemberFormDialog";
import { MembersTable } from "@/components/users/MembersTable";
import { RoleFormDialog } from "@/components/users/RoleFormDialog";
import { RolesTable } from "@/components/users/RolesTable";
import { Button } from "@/components/ui/button";
import { memberFullName, useDeleteMember, useMembers, useSetMemberActive } from "@/lib/members";
import { ApiError, useMyRestaurant } from "@/lib/restaurant";
import { roleDeactivateWarning, useDeleteRole, useRoles, useUpdateRole } from "@/lib/roles";
import { USERS_TABS, usersTabPath } from "@/lib/users-tabs";

const TABS = USERS_TABS.map((tab) => ({ to: usersTabPath(tab), label: tab.label }));

/** "Usuarios" (owner only): account-wide users and roles shared across all locales. */
export function UsersPage() {
  return (
    <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-5">
      <h1 className="m-0 font-display text-[28px] font-extrabold sm:text-[32px]">Usuarios</h1>
      <PageTabs label="Secciones de Usuarios" tabs={TABS} />
      <Outlet />
    </div>
  );
}

function TabHeader({ description, action }: { description: string; action: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="m-0 max-w-[560px] text-sm text-muted">{description}</p>
      {action}
    </div>
  );
}

type MemberConfirm = { kind: "deactivate" | "delete"; member: Member };

/** Tab "Usuarios": everyone in the account across all locales, with locale filter and access panel. */
export function UsersMembersTab() {
  const { data: restaurant } = useMyRestaurant();
  const [page, setPage] = useState(1);
  const [localeFilter, setLocaleFilter] = useState("");
  const localeFilterId = useId();
  const members = useMembers(page, localeFilter || undefined);
  const roles = useRoles();
  const setActive = useSetMemberActive();
  const deleteMember = useDeleteMember();

  const [form, setForm] = useState<{ member: Member | null } | null>(null);
  const [accessMemberId, setAccessMemberId] = useState<string | null>(null);
  const [passwordFor, setPasswordFor] = useState<Member | null>(null);
  const [confirm, setConfirm] = useState<MemberConfirm | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const list = members.data;
  const locales = restaurant?.locales ?? [];
  const totalPages = list ? Math.max(1, Math.ceil(list.total / (list.limit || MEMBER_PAGE_SIZE))) : 1;
  const accessMember = accessMemberId ? list?.members.find((m) => m.id === accessMemberId) ?? null : null;

  async function changeActive(member: Member, active: boolean) {
    setActionError(null);
    try {
      await setActive.mutateAsync({ id: member.id, active });
      toast.success(active ? `${memberFullName(member)} ya puede entrar.` : `Desactivamos a ${memberFullName(member)}.`);
      setConfirm(null);
    } catch (cause) {
      const message = actionFailure(cause, active ? "activar" : "desactivar");
      if (confirm) setConfirmError(message);
      else setActionError(message);
    }
  }

  async function remove(member: Member) {
    try {
      await deleteMember.mutateAsync(member.id);
      toast.success(`Eliminamos a ${memberFullName(member)}.`);
      setConfirm(null);
      if (list && list.members.length === 1 && page > 1) setPage(page - 1);
    } catch (cause) {
      setConfirmError(actionFailure(cause, "eliminar"));
    }
  }

  function askConfirm(next: MemberConfirm) {
    setConfirmError(null);
    setConfirm(next);
  }

  return (
    <div className="flex flex-col gap-4">
      <TabHeader
        description="Todas las personas de tus locales. Cada una tiene un solo usuario y un solo rol."
        action={
          <Button
            type="button"
            disabled={!roles.data || !restaurant}
            onClick={() => setForm({ member: null })}
            className="min-h-12 rounded-xl px-[22px] text-[15px]"
          >
            Crear usuario
          </Button>
        }
      />

      {locales.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={localeFilterId} className="text-sm font-bold text-muted">
            Local
          </label>
          <select
            id={localeFilterId}
            value={localeFilter}
            onChange={(event) => {
              setLocaleFilter(event.target.value);
              setPage(1);
            }}
            className="box-border h-10 rounded-xl border border-line bg-white px-3 text-sm text-ink outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
          >
            <option value="">Todos</option>
            {locales.map((locale) => (
              <option key={locale.id} value={locale.id}>
                {locale.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {actionError && (
        <Notice tone="error">
          {actionError}
          {actionError === MEMBERS_LIMIT_MESSAGE && <PlansLink />}
        </Notice>
      )}

      {members.isPending || members.isPlaceholderData ? (
        <SkeletonTable label="Cargando usuarios" columns={5} />
      ) : members.isError && !list ? (
        <QueryError message="No pudimos cargar los usuarios." onRetry={() => void members.refetch()} retrying={members.isRefetching} />
      ) : list ? (
        <>
          {members.isError && (
            <QueryError compact message="No pudimos actualizar la lista." onRetry={() => void members.refetch()} retrying={members.isRefetching} />
          )}
          <MembersTable
            members={list.members}
            locales={locales}
            savingId={setActive.isPending ? setActive.variables?.id : null}
            onEdit={(member) => setForm({ member })}
            onInspectAccess={(member) => setAccessMemberId(member.id)}
            onChangePassword={setPasswordFor}
            onToggleActive={(member, active) => (active ? void changeActive(member, true) : askConfirm({ kind: "deactivate", member }))}
            onDelete={(member) => askConfirm({ kind: "delete", member })}
          />
          {totalPages > 1 && (
            <nav aria-label="Páginas de usuarios" className="flex items-center justify-between gap-3">
              <Button type="button" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)} className="min-h-11 px-4 text-sm">
                Anterior
              </Button>
              <span className="text-sm text-muted">
                Página {list.page} de {totalPages}
              </span>
              <Button type="button" variant="outline" disabled={page >= totalPages} onClick={() => setPage(page + 1)} className="min-h-11 px-4 text-sm">
                Siguiente
              </Button>
            </nav>
          )}
        </>
      ) : null}

      {form && roles.data && restaurant && (
        <MemberFormDialog
          member={form.member}
          roles={roles.data}
          locales={locales}
          activeRestaurantId={restaurant.id}
          onClose={() => setForm(null)}
        />
      )}
      {accessMember && (
        <MemberAccessDialog
          member={accessMember}
          role={roles.data?.find((role) => role.id === accessMember.role.id)}
          locales={locales}
          onClose={() => setAccessMemberId(null)}
        />
      )}
      {passwordFor && <ChangePasswordDialog member={passwordFor} onClose={() => setPasswordFor(null)} />}

      {confirm?.kind === "deactivate" && (
        <ConfirmDialog
          title={`Desactivar a ${memberFullName(confirm.member)}`}
          confirmLabel="Desactivar"
          pending={setActive.isPending}
          error={confirmError}
          onConfirm={() => void changeActive(confirm.member, false)}
          onCancel={() => setConfirm(null)}
        >
          {memberFullName(confirm.member)} no va a poder entrar hasta que lo actives de nuevo.
        </ConfirmDialog>
      )}
      {confirm?.kind === "delete" && (
        <ConfirmDialog
          title={`Eliminar a ${memberFullName(confirm.member)}`}
          confirmLabel="Eliminar"
          danger
          pending={deleteMember.isPending}
          error={confirmError}
          onConfirm={() => void remove(confirm.member)}
          onCancel={() => setConfirm(null)}
        >
          Se borra la cuenta de {memberFullName(confirm.member)}. No se puede deshacer.
        </ConfirmDialog>
      )}
    </div>
  );
}

type RoleConfirm = { kind: "deactivate" | "delete"; role: Role };

/** Tab "Roles y permisos": shared across every locale of the owner's account. */
export function UsersRolesTab() {
  const roles = useRoles();
  const updateRole = useUpdateRole();
  const deleteRole = useDeleteRole();

  const [form, setForm] = useState<{ role: Role | null } | null>(null);
  const [confirm, setConfirm] = useState<RoleConfirm | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  async function changeActive(role: Role, active: boolean) {
    setActionError(null);
    try {
      await updateRole.mutateAsync({ id: role.id, body: { active } });
      toast.success(active ? `Activamos el rol ${role.name}.` : `Desactivamos el rol ${role.name}.`);
      setConfirm(null);
    } catch (cause) {
      const message = actionFailure(cause, active ? "activar" : "desactivar");
      if (confirm) setConfirmError(message);
      else setActionError(message);
    }
  }

  async function remove(role: Role) {
    try {
      await deleteRole.mutateAsync(role.id);
      toast.success(`Eliminamos el rol ${role.name}.`);
      setConfirm(null);
    } catch (cause) {
      setConfirmError(
        cause instanceof ApiError && cause.code === "ROLE_IN_USE"
          ? "Este rol ya tiene usuarios. Asignales otro rol antes de eliminarlo."
          : actionFailure(cause, "eliminar"),
      );
    }
  }

  function askConfirm(next: RoleConfirm) {
    setConfirmError(null);
    setConfirm(next);
  }

  function toggle(role: Role, active: boolean) {
    if (!active && roleDeactivateWarning(role)) askConfirm({ kind: "deactivate", role });
    else void changeActive(role, active);
  }

  return (
    <div className="flex flex-col gap-4">
      <TabHeader
        description="Un rol se define una vez y vale en todos tus locales. Decide qué ve y qué puede hacer cada persona."
        action={
          <Button type="button" onClick={() => setForm({ role: null })} className="min-h-12 rounded-xl px-[22px] text-[15px]">
            Crear rol
          </Button>
        }
      />

      {actionError && <Notice tone="error">{actionError}</Notice>}

      {roles.isPending ? (
        <SkeletonTable label="Cargando roles" columns={4} rows={4} />
      ) : roles.isError && !roles.data ? (
        <QueryError message="No pudimos cargar los roles." onRetry={() => void roles.refetch()} retrying={roles.isRefetching} />
      ) : roles.data ? (
        <RolesTable
          roles={roles.data}
          savingId={updateRole.isPending ? updateRole.variables?.id : null}
          onEdit={(role) => setForm({ role })}
          onDelete={(role) => askConfirm({ kind: "delete", role })}
          onToggleActive={toggle}
        />
      ) : null}

      {form && <RoleFormDialog role={form.role} onClose={() => setForm(null)} />}

      {confirm?.kind === "deactivate" && (
        <ConfirmDialog
          title={`Desactivar el rol ${confirm.role.name}`}
          confirmLabel="Desactivar"
          pending={updateRole.isPending}
          error={confirmError}
          onConfirm={() => void changeActive(confirm.role, false)}
          onCancel={() => setConfirm(null)}
        >
          {roleDeactivateWarning(confirm.role)}
        </ConfirmDialog>
      )}
      {confirm?.kind === "delete" && (
        <ConfirmDialog
          title={`Eliminar el rol ${confirm.role.name}`}
          confirmLabel="Eliminar"
          danger
          pending={deleteRole.isPending}
          error={confirmError}
          onConfirm={() => void remove(confirm.role)}
          onCancel={() => setConfirm(null)}
        >
          Se borra el rol {confirm.role.name}. No se puede deshacer.
        </ConfirmDialog>
      )}
    </div>
  );
}

/** Copy of a failed owner action; the codes the API uses for "the thing changed under you" get their own. */
export function actionFailure(cause: unknown, verb: string): string {
  if (isMembersLimit(cause)) return MEMBERS_LIMIT_MESSAGE;
  if (cause instanceof ApiError) {
    if (cause.code === "MEMBER_NOT_FOUND" || cause.code === "ROLE_NOT_FOUND") {
      return "Ya no existe. Recargá la página para ver la lista actualizada.";
    }
    if (cause.code === "MEMBER_HAS_HISTORY") {
      return "Tiene pedidos asignados. Desactivalo en lugar de eliminarlo.";
    }
    if (cause.code === "OWNER_IMMUTABLE") return "El dueño no se puede modificar.";
    if (cause.code === "SYSTEM_ROLE") return "El rol del dueño no se puede modificar.";
  }
  return `No pudimos ${verb}. Probá de nuevo.`;
}
