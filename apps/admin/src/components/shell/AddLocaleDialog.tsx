import { useState, type ChangeEvent } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  RESTAURANT_MESSAGES,
  createLocaleSchema,
  slugSchema,
  slugify,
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
  useSlugAvailability,
} from "@/lib/restaurant";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { cn } from "@/lib/utils";

const SLUG_CHECK_DELAY_MS = 400;

const UNAVAILABLE_MESSAGES: Record<SlugUnavailableReason, string> = {
  invalid: RESTAURANT_MESSAGES.slugInvalid,
  reserved: RESTAURANT_MESSAGES.slugReserved,
  taken: RESTAURANT_MESSAGES.slugTaken,
};

type SlugStatus = { tone: "success" | "error" | "muted"; text: string } | null;

export function AddLocaleDialog({ onClose, onCreated }: { onClose: () => void; onCreated?: () => void }) {
  const queryClient = useQueryClient();
  const createLocale = useCreateLocale();
  const [slugEditedByUser, setSlugEditedByUser] = useState(false);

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

  async function onValid(values: CreateLocaleInput) {
    const check = await queryClient.fetchQuery(slugAvailabilityOptions(values.slug)).catch(() => null);
    if (check && !check.available) {
      setError("slug", { message: UNAVAILABLE_MESSAGES[check.reason ?? "taken"] }, { shouldFocus: true });
      return;
    }

    try {
      const created = await createLocale.mutateAsync(values);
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
          hint="Número de Argentina, con código de área. Nosotros armamos el link internacional."
          error={errors.whatsapp?.message}
          {...register("whatsapp")}
        />

        {errors.root?.message && <Notice tone="error">{errors.root.message}</Notice>}

        <div className="flex flex-col-reverse gap-3 pt-1 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" disabled={isSubmitting} onClick={onClose} className="px-5">
            Cancelar
          </Button>
          <Button type="submit" disabled={isSubmitting} className="min-h-12 rounded-xl px-6 text-[15px]">
            {isSubmitting ? "Creando…" : "Crear local"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
