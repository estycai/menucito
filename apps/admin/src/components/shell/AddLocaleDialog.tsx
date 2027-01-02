import { useId, useState, type ChangeEvent } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  DEFAULT_COPY_LOCALE_ITEMS,
  RESTAURANT_MESSAGES,
  createLocaleSchema,
  slugSchema,
  slugify,
  type CopyLocaleItem,
  type CreateLocaleInput,
  type SlugUnavailableReason,
} from "@menucito/shared";
import { Notice } from "@/components/AuthLayout";
import { FormField } from "@/components/FormField";
import { Modal } from "@/components/Modal";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  ApiError,
  PUBLIC_BASE,
  SLUG_AVAILABILITY_KEY,
  slugAvailabilityOptions,
  useCreateLocale,
  useMyRestaurant,
  useSlugAvailability,
} from "@/lib/restaurant";
import { extraLocaleConfirmText } from "@/lib/plans";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { cn } from "@/lib/utils";

const SLUG_CHECK_DELAY_MS = 400;

const UNAVAILABLE_MESSAGES: Record<SlugUnavailableReason, string> = {
  invalid: RESTAURANT_MESSAGES.slugInvalid,
  reserved: RESTAURANT_MESSAGES.slugReserved,
  taken: RESTAURANT_MESSAGES.slugTaken,
};

const COPY_ITEM_OPTIONS: readonly { key: CopyLocaleItem; label: string; hint: string }[] = [
  { key: "menu", label: "Menú", hint: "Categorías, productos y fotos" },
  { key: "hours", label: "Horarios", hint: "Días y franjas de atención" },
  { key: "appearance", label: "Apariencia", hint: "Logo, portada y colores" },
  { key: "payments", label: "Medios de pago", hint: "Efectivo, transferencia y alias" },
  { key: "orderSettings", label: "Ajustes de pedidos", hint: "Mensajes y mínimo de compra" },
  { key: "deliveryZones", label: "Delivery y zonas", hint: "Depende de la dirección" },
  { key: "customerTags", label: "Etiquetas de clientes", hint: "Solo etiquetas, sin clientes" },
];

const selectClass =
  "box-border h-12 w-full min-w-0 rounded-xl border border-line bg-white px-3 text-base text-ink outline-none focus:border-primary focus:ring-2 focus:ring-primary/20";

type SlugStatus = { tone: "success" | "error" | "muted"; text: string } | null;

export function AddLocaleDialog({
  onClose,
  onCreated,
  extraLocale = false,
}: {
  onClose: () => void;
  onCreated?: () => void;
  /** The locale goes beyond the plan's included ones: the owner confirms the extra charge (Pro, spec 25). */
  extraLocale?: boolean;
}) {
  const queryClient = useQueryClient();
  const { data: currentRestaurant } = useMyRestaurant();
  const createLocale = useCreateLocale();
  const copySelectId = useId();
  const locales = currentRestaurant?.locales ?? [];
  const [slugEditedByUser, setSlugEditedByUser] = useState(false);
  const [copySourceId, setCopySourceId] = useState<string>(() => currentRestaurant?.id ?? locales[0]?.id ?? "");
  const [copyItems, setCopyItems] = useState<CopyLocaleItem[]>(() => [...DEFAULT_COPY_LOCALE_ITEMS]);

  const {
    register,
    handleSubmit,
    setValue,
    setError,
    control,
    formState: { errors, isSubmitted, isSubmitting },
  } = useForm<CreateLocaleInput>({
    resolver: zodResolver(createLocaleSchema),
    defaultValues: { name: "", slug: "", whatsapp: "" },
  });

  const slug = useWatch({ control, name: "slug" });
  const debouncedSlug = useDebouncedValue(slug, SLUG_CHECK_DELAY_MS);
  const settled = debouncedSlug === slug;
  const localSlugCheck = slugSchema.safeParse(debouncedSlug);
  const availability = useSlugAvailability(debouncedSlug, localSlugCheck.success);

  function slugStatus(): SlugStatus {
    if (errors.slug?.message) return { tone: "error", text: errors.slug.message };
    if (!slug || !settled) return null;
    if (!localSlugCheck.success) {
      return { tone: "error", text: localSlugCheck.error.issues[0]?.message ?? RESTAURANT_MESSAGES.slugInvalid };
    }
    if (availability.isPending) return { tone: "muted", text: "Verificando disponibilidad..." };
    if (availability.isError) return { tone: "error", text: "No pudimos verificar el link. Probá de nuevo." };
    if (availability.data.available) {
      return { tone: "success", text: "Disponible. Este link va en tu QR y en tus redes." };
    }
    return { tone: "error", text: UNAVAILABLE_MESSAGES[availability.data.reason ?? "taken"] };
  }

  function toggleCopyItem(item: CopyLocaleItem, checked: boolean) {
    setCopyItems((prev) => (checked ? (prev.includes(item) ? prev : [...prev, item]) : prev.filter((x) => x !== item)));
  }

  async function onValid(values: CreateLocaleInput) {
    const check = await queryClient.fetchQuery(slugAvailabilityOptions(values.slug)).catch(() => null);
    if (check && !check.available) {
      setError("slug", { message: UNAVAILABLE_MESSAGES[check.reason ?? "taken"] }, { shouldFocus: true });
      return;
    }

    const base: CreateLocaleInput =
      copySourceId && copyItems.length > 0
        ? { ...values, copyFrom: { restaurantId: copySourceId, items: copyItems } }
        : { name: values.name, slug: values.slug, whatsapp: values.whatsapp };
    const payload: CreateLocaleInput = extraLocale ? { ...base, addExtraLocale: true } : base;

    try {
      const created = await createLocale.mutateAsync(payload);
      toast.success(`Creamos ${created.name}.`);
      onCreated?.();
      onClose();
    } catch (error) {
      if (error instanceof ApiError && error.code === "SLUG_TAKEN") {
        await queryClient.invalidateQueries({ queryKey: [...SLUG_AVAILABILITY_KEY, values.slug] });
        setError("slug", { message: RESTAURANT_MESSAGES.slugTaken }, { shouldFocus: true });
      } else if (error instanceof ApiError && error.code === "PLAN_LIMIT") {
        setError("root", { message: error.message });
      } else {
        setError("root", { message: "No pudimos crear el local. Revisá los datos y probá de nuevo." });
      }
    }
  }

  const status = slugStatus();

  return (
    <Modal title="Agregar local" onClose={onClose}>
      <form noValidate onSubmit={handleSubmit(onValid)} className="flex flex-col gap-4">
        <FormField
          label="Nombre del local"
          autoComplete="organization"
          autoFocus
          placeholder="Ej: EbBurger Zona 2"
          error={errors.name?.message}
          {...register("name", {
            onChange: (event: ChangeEvent<HTMLInputElement>) => {
              if (slugEditedByUser) return;
              setValue("slug", slugify(event.target.value), { shouldValidate: isSubmitted });
            },
          })}
        />

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="add-locale-slug">Link del menú</Label>
          <div
            className={cn(
              "box-border flex h-12 items-center overflow-hidden rounded-xl border bg-white focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20",
              status?.tone === "error" ? "border-danger" : "border-line",
            )}
          >
            <span className="flex h-full items-center bg-addon px-3 text-[15px] text-muted">{PUBLIC_BASE}/</span>
            <input
              id="add-locale-slug"
              type="text"
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={status?.tone === "error" ? true : undefined}
              aria-describedby={status ? "add-locale-slug-status" : undefined}
              className="h-full min-w-0 flex-1 border-0 bg-white px-3 text-base text-ink outline-none"
              {...register("slug", {
                onChange: (event: ChangeEvent<HTMLInputElement>) => {
                  setSlugEditedByUser(event.target.value !== "");
                },
              })}
            />
          </div>
          {status && (
            <p
              id="add-locale-slug-status"
              aria-live="polite"
              className={cn(
                "m-0",
                status.tone === "error" && "text-[13px] text-danger",
                status.tone === "success" && "text-xs text-success",
                status.tone === "muted" && "text-xs text-muted",
              )}
            >
              {status.text}
            </p>
          )}
        </div>

        <FormField
          label="WhatsApp para recibir pedidos"
          type="tel"
          autoComplete="tel"
          placeholder="011 15 1234-5678"
          hint="Usá el WhatsApp Business del local, con código de área. Si después activás los avisos automáticos, conectás este mismo número."
          error={errors.whatsapp?.message}
          {...register("whatsapp")}
        />

        {locales.length > 0 && (
          <div className="flex flex-col gap-2.5 border-t border-line pt-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={copySelectId}>Copiar de</Label>
              <select
                id={copySelectId}
                value={copySourceId}
                onChange={(event) => setCopySourceId(event.target.value)}
                className={selectClass}
              >
                <option value="">No copiar nada</option>
                {locales.map((locale) => (
                  <option key={locale.id} value={locale.id}>
                    {locale.name}
                  </option>
                ))}
              </select>
            </div>

            {copySourceId !== "" && (
              <>
                <div className="grid grid-cols-1 gap-2 rounded-xl border border-line bg-bg/40 p-3 sm:grid-cols-2">
                  {COPY_ITEM_OPTIONS.map((option) => {
                    const checked = copyItems.includes(option.key);
                    return (
                      <label
                        key={option.key}
                        className="flex min-h-10 cursor-pointer items-start gap-2.5 rounded-lg p-1.5 text-sm hover:bg-white"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(event) => toggleCopyItem(option.key, event.target.checked)}
                          className="mt-0.5 size-4 shrink-0 accent-primary"
                        />
                        <span className="flex min-w-0 flex-col">
                          <span className="font-bold text-ink">{option.label}</span>
                          <span className="text-xs text-muted">{option.hint}</span>
                        </span>
                      </label>
                    );
                  })}
                </div>
                <p className="m-0 text-xs text-muted">
                  Se copia una sola vez. La dirección, clientes, pedidos, cajas y la conexión de WhatsApp no se copian.
                </p>
              </>
            )}
          </div>
        )}

        {extraLocale && (
          <Notice tone="info">
            Este local es un local extra de tu plan Pro.{" "}
            {extraLocaleConfirmText(currentRestaurant?.account.extraLocales ?? 0)}
          </Notice>
        )}

        {errors.root?.message && <Notice tone="error">{errors.root.message}</Notice>}

        <div className="flex flex-col-reverse gap-3 pt-1 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" disabled={isSubmitting} onClick={onClose} className="px-5">
            Cancelar
          </Button>
          <Button type="submit" disabled={isSubmitting} loading={isSubmitting} className="min-h-12 rounded-xl px-6 text-[15px]">
            {isSubmitting ? "Creando…" : extraLocale ? "Confirmar y crear local" : "Crear local"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
