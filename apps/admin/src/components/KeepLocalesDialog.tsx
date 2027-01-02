import { useState } from "react";
import { pickLocalesToKeep, type LocaleSummary } from "@menucito/shared";
import { Notice } from "@/components/AuthLayout";
import { Modal } from "@/components/Modal";
import { RestaurantAvatar } from "@/components/RestaurantAvatar";
import { Button } from "@/components/ui/button";
import { publicMenuUrl } from "@/lib/restaurant";

interface KeepLocalesDialogProps {
  /** The account's locales, oldest first. */
  locales: LocaleSummary[];
  /** How many locales the new plan keeps active. */
  max: number;
  pending?: boolean;
  /** Shown inside the dialog when the change failed, so it stays open for another try. */
  error?: string | null;
  onConfirm: (keepRestaurantIds: string[]) => void;
  onCancel: () => void;
}

/**
 * "¿Qué local sigue activo?": step of a downgrade that leaves more locales than the plan allows (spec 20c).
 * The oldest ones start selected; the rest are paused, never deleted.
 */
export function KeepLocalesDialog({ locales, max, pending = false, error, onConfirm, onCancel }: KeepLocalesDialogProps) {
  const [selected, setSelected] = useState<string[]>(() => pickLocalesToKeep(locales, max));
  const single = max === 1;
  const full = selected.length >= max;

  function toggle(id: string) {
    if (single) setSelected([id]);
    else setSelected((current) => (current.includes(id) ? current.filter((value) => value !== id) : [...current, id]));
  }

  return (
    <Modal title={single ? "¿Qué local sigue activo?" : "¿Qué locales siguen activos?"} size="sm" onClose={onCancel}>
      <p className="m-0 text-[15px] leading-normal text-ink">
        Tu nuevo plan permite {max} {single ? "local activo" : "locales activos"}. Los demás quedan pausados: no se borra nada
        y se reactivan si volvés a subir de plan.
      </p>
      <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
        <legend className="sr-only">{single ? "Local que sigue activo" : "Locales que siguen activos"}</legend>
        {locales.map((locale) => {
          const checked = selected.includes(locale.id);
          return (
            <label
              key={locale.id}
              className="flex min-h-14 cursor-pointer items-center gap-3 rounded-xl border border-line px-3 py-2 has-[:checked]:border-primary has-[:checked]:bg-primary-soft"
            >
              <input
                type={single ? "radio" : "checkbox"}
                name="keep-locale"
                className="size-4 accent-primary"
                checked={checked}
                disabled={!single && !checked && full}
                onChange={() => toggle(locale.id)}
              />
              <RestaurantAvatar name={locale.name} logoUrl={locale.logoUrl} size="sm" />
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-bold">{locale.name}</span>
                <span className="truncate text-xs text-muted">{publicMenuUrl(locale.slug)}</span>
              </span>
            </label>
          );
        })}
      </fieldset>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" disabled={pending} onClick={onCancel} className="px-5">
          Cancelar
        </Button>
        <Button
          type="button"
          disabled={pending || selected.length !== max}
          loading={pending}
          onClick={() => onConfirm(selected)}
          className="min-h-12 rounded-xl px-5 text-[15px]"
        >
          {pending ? "Un momento…" : "Confirmar cambio"}
        </Button>
      </div>
    </Modal>
  );
}
