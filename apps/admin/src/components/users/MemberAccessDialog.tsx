import { useState } from "react";
import { toast } from "sonner";
import { PERMISSION_SECTIONS, type LocaleSummary, type Member, type Role } from "@menucito/shared";
import { Notice } from "@/components/AuthLayout";
import { Modal } from "@/components/Modal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { memberFullName, useUpdateMember } from "@/lib/members";
import { publicMenuUrl } from "@/lib/restaurant";

interface MemberAccessDialogProps {
  member: Member;
  role: Role | undefined;
  locales: readonly LocaleSummary[];
  onClose: () => void;
}

/**
 * Access inspection panel for a single person: shows which locales they can open (with one-click
 * "Dar acceso" / "Quitar") and what their role allows them to do across those locales.
 */
export function MemberAccessDialog({ member, role, locales, onClose }: MemberAccessDialogProps) {
  const update = useUpdateMember();
  const [error, setError] = useState<string | null>(null);
  const [busyLocaleId, setBusyLocaleId] = useState<string | null>(null);

  const name = memberFullName(member);
  const assignedSet = new Set(member.allLocales ? locales.map((l) => l.id) : member.restaurantIds);
  const grantedSet = new Set<string>(role?.permissions ?? []);

  async function toggleLocale(locale: LocaleSummary, grant: boolean) {
    setError(null);
    setBusyLocaleId(locale.id);
    const nextIds = grant
      ? [...assignedSet, locale.id]
      : [...assignedSet].filter((id) => id !== locale.id);
    try {
      await update.mutateAsync({
        id: member.id,
        body: { allLocales: false, restaurantIds: nextIds },
      });
      toast.success(grant ? `Dimos acceso a ${locale.name}.` : `Quitamos el acceso a ${locale.name}.`);
    } catch {
      setError("No pudimos actualizar el acceso. Probá de nuevo.");
    } finally {
      setBusyLocaleId(null);
    }
  }

  const grantedSections = PERMISSION_SECTIONS.filter((section) => grantedSet.has(section.key)).map((section) => {
    const subs = section.subpermissions
      .filter((sub) => grantedSet.has(sub.key))
      .map((sub) => sub.label);
    return { key: section.key, label: section.label, subs };
  });

  return (
    <Modal title={`Accesos de ${name}`} onClose={onClose}>
      <div className="flex flex-col gap-5">
        {error && <Notice tone="error">{error}</Notice>}

        <section className="flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="m-0 text-sm font-bold text-ink">Dónde entra</h3>
            {member.allLocales && <Badge tone="info">Todos mis locales</Badge>}
          </div>

          {member.isOwner ? (
            <p className="m-0 text-sm text-muted">
              Como dueño, tiene acceso automático a todos los locales actuales y futuros de tu cuenta.
            </p>
          ) : member.allLocales ? (
            <p className="m-0 text-xs text-muted">
              Tiene acceso automático a todos tus locales, incluidos los que agregues después. Si quitás uno, pasa a tener acceso por local.
            </p>
          ) : null}

          <ul className="m-0 flex list-none flex-col divide-y divide-line-soft rounded-xl border border-line bg-white p-0">
            {locales.map((locale) => {
              const hasAccess = assignedSet.has(locale.id);
              const busy = busyLocaleId === locale.id;
              return (
                <li key={locale.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate text-sm font-bold text-ink">{locale.name}</span>
                    <span className="truncate text-xs text-muted">{publicMenuUrl(locale.slug)}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {member.isOwner ? (
                      <Badge tone="info">Siempre</Badge>
                    ) : hasAccess ? (
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={update.isPending}
                        loading={busy}
                        onClick={() => void toggleLocale(locale, false)}
                        className="min-h-9 px-3 text-sm text-danger"
                      >
                        {busy ? "Quitando…" : "Quitar"}
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={update.isPending}
                        loading={busy}
                        onClick={() => void toggleLocale(locale, true)}
                        className="min-h-9 px-3 text-sm"
                      >
                        {busy ? "Dando…" : "Dar acceso"}
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>

        <section className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="m-0 text-sm font-bold text-ink">Qué puede hacer</h3>
            <Badge tone={member.role.active ? "neutral" : "warning"}>
              {member.role.active ? member.role.name : `${member.role.name} (inactivo)`}
            </Badge>
          </div>

          {member.isOwner ? (
            <p className="m-0 text-sm text-muted">Tiene acceso completo a todas las secciones, usuarios, roles y plan.</p>
          ) : !member.role.active ? (
            <p className="m-0 text-sm text-muted">El rol está desactivado, por lo que no puede abrir ninguna sección.</p>
          ) : grantedSections.length === 0 ? (
            <p className="m-0 text-sm text-muted">Este rol no tiene permisos en el panel.</p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-1.5 rounded-xl border border-line bg-bg/50 p-3 text-sm">
              {grantedSections.map((section) => (
                <li key={section.key} className="flex flex-col">
                  <span className="font-bold text-ink">{section.label}</span>
                  {section.subs.length > 0 && (
                    <span className="text-xs text-muted">{section.subs.join(" · ")}</span>
                  )}
                </li>
              ))}
            </ul>
          )}

          {member.isCourier && (
            <p className="m-0 text-xs text-muted">
              Está marcado como repartidor: ve “Mis repartos” del local activo en su pestaña.
            </p>
          )}
        </section>

        <div className="flex justify-end">
          <Button type="button" variant="outline" onClick={onClose} className="px-5">
            Cerrar
          </Button>
        </div>
      </div>
    </Modal>
  );
}
