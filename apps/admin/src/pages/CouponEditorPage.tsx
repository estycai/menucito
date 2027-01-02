import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { toast } from "sonner";
import {
  couponSummary,
  createCouponSchema,
  formatArs,
  formatCustomerPhone,
  generateCouponCode,
  normalizeCouponCode,
  type CouponAudience,
  type CouponDetail,
  type CouponKind,
  type CouponOptionsResponse,
  type CouponScope,
  type CouponTargetInput,
} from "@menucito/shared";
import { Notice } from "@/components/AuthLayout";
import { QueryError } from "@/components/QueryError";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { SkeletonCards, SkeletonList } from "@/components/ui/skeleton";
import {
  findCrossLocaleProductMatches,
  formatCouponDates,
  useCouponCustomers,
  useCouponDetail,
  useCouponOptions,
  useCreateCoupon,
  useUpdateCoupon,
  type CrossLocaleProductMatch,
} from "@/lib/coupons";
import { ApiError } from "@/lib/restaurant";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { useDocumentTitle } from "@/lib/use-document-title";
import { cn } from "@/lib/utils";

function targetKey(t: { restaurantId: string; productId?: string | null; categoryId?: string | null }) {
  return t.productId ? `p:${t.restaurantId}:${t.productId}` : `c:${t.restaurantId}:${t.categoryId}`;
}

export function CouponEditorPage() {
  const { id } = useParams();
  const isEdit = Boolean(id);
  useDocumentTitle(isEdit ? "Editar cupón" : "Nuevo cupón");

  const optionsQuery = useCouponOptions(true);
  const detailQuery = useCouponDetail(id);

  if (optionsQuery.isLoading || (isEdit && detailQuery.isLoading)) {
    return <SkeletonCards label="Cargando cupón" cards={3} className="mx-auto w-full max-w-[1040px]" />;
  }
  if (optionsQuery.isError || !optionsQuery.data || (isEdit && (detailQuery.isError || !detailQuery.data))) {
    return (
      <QueryError
        message="No pudimos cargar los datos del cupón."
        onRetry={() => {
          void optionsQuery.refetch();
          if (isEdit) void detailQuery.refetch();
        }}
      />
    );
  }
  if (isEdit && detailQuery.data && !detailQuery.data.canEdit) {
    return (
      <div className="mx-auto max-w-[640px] rounded-2xl border border-line bg-white p-6">
        <p className="m-0 text-sm text-muted">
          No tenés acceso a todos los locales de este cupón para editarlo.
        </p>
        <Link to={`/cupones/${detailQuery.data.id}`} className="mt-3 inline-block text-sm font-bold text-link underline">
          Volver al detalle
        </Link>
      </div>
    );
  }

  return (
    <CouponEditorForm
      key={detailQuery.data?.id ?? "new"}
      id={id}
      options={optionsQuery.data}
      detail={detailQuery.data}
    />
  );
}

function CouponEditorForm({
  id,
  options,
  detail,
}: {
  id: string | undefined;
  options: CouponOptionsResponse;
  detail: CouponDetail | undefined;
}) {
  const isEdit = Boolean(id && detail);
  const navigate = useNavigate();
  const createMutation = useCreateCoupon();
  const updateMutation = useUpdateCoupon(id ?? "");

  const [code, setCode] = useState(() => detail?.code ?? "");
  const [kind, setKind] = useState<CouponKind>(() => detail?.kind ?? "percent");
  const [valueInput, setValueInput] = useState(() =>
    detail ? (detail.kind === "percent" ? String(detail.value) : String(Math.round(detail.value / 100))) : "20",
  );
  const [capPesos, setCapPesos] = useState(() =>
    detail?.capCents != null ? String(Math.round(detail.capCents / 100)) : "",
  );
  const [allLocales, setAllLocales] = useState(() =>
    detail ? detail.allLocales : options.canSelectAllLocales,
  );
  const [selectedLocales, setSelectedLocales] = useState<string[]>(() =>
    detail
      ? detail.allLocales
        ? []
        : detail.locales.map((l) => l.id)
      : options.canSelectAllLocales
        ? []
        : options.locales.filter((l) => !l.paused).map((l) => l.id),
  );
  const [scope, setScope] = useState<CouponScope>(() => detail?.scope ?? "all");
  const [targets, setTargets] = useState<CouponTargetInput[]>(() =>
    detail
      ? detail.targets.map((t) => ({
          restaurantId: t.restaurantId,
          productId: t.productId,
          categoryId: t.categoryId,
        }))
      : [],
  );
  const [audience, setAudience] = useState<CouponAudience>(() => detail?.audience ?? "everyone");
  const [customerPhones, setCustomerPhones] = useState<string[]>(
    () => detail?.linkedCustomers?.map((c) => c.phone) ?? [],
  );
  const [customerSearch, setCustomerSearch] = useState("");
  const [minOrderPesos, setMinOrderPesos] = useState(() =>
    detail?.minOrderCents != null ? String(Math.round(detail.minOrderCents / 100)) : "",
  );
  const [maxUsesInput, setMaxUsesInput] = useState(() => (detail?.maxUses != null ? String(detail.maxUses) : ""));
  const [maxPerCustomerInput, setMaxPerCustomerInput] = useState(() =>
    detail ? (detail.maxUsesPerCustomer != null ? String(detail.maxUsesPerCustomer) : "") : "1",
  );
  const [startsAt, setStartsAt] = useState(() => detail?.startsAt ?? "");
  const [endsAt, setEndsAt] = useState(() => detail?.endsAt ?? "");
  const [active, setActive] = useState(() => detail?.active ?? true);
  const [error, setError] = useState<string | null>(null);
  const [suggestion, setSuggestion] = useState<{
    productName: string;
    matches: CrossLocaleProductMatch[];
  } | null>(null);

  const locked = Boolean(isEdit && detail?.hasOrders);
  const multiLocale = options.locales.length > 1;

  const coveredLocaleIds = useMemo(() => {
    if (!options) return new Set<string>();
    if (allLocales) return new Set(options.locales.map((l) => l.id));
    return new Set(selectedLocales);
  }, [options, allLocales, selectedLocales]);

  const coveredLocales = useMemo(
    () => (options?.locales ?? []).filter((l) => coveredLocaleIds.has(l.id)),
    [options, coveredLocaleIds],
  );

  const targetKeys = useMemo(() => new Set(targets.map(targetKey)), [targets]);
  const selectedProductIds = useMemo(
    () => new Set(targets.map((t) => t.productId).filter((id): id is string => Boolean(id))),
    [targets],
  );

  const debouncedCustomerQ = useDebouncedValue(customerSearch, 250);
  const customersQuery = useCouponCustomers(
    debouncedCustomerQ,
    allLocales ? [] : selectedLocales,
    Boolean(options?.canViewCustomers && audience === "linked"),
  );

  const customersByLocale = useMemo(() => {
    const map = new Map<string, { restaurantName: string; items: { phone: string; name: string }[] }>();
    for (const c of customersQuery.data ?? []) {
      const group = map.get(c.restaurantId) ?? { restaurantName: c.restaurantName, items: [] };
      group.items.push({ phone: c.phone, name: c.name });
      map.set(c.restaurantId, group);
    }
    return [...map.entries()];
  }, [customersQuery.data]);

  const localesWithoutTargets = useMemo(() => {
    if (scope !== "items") return [];
    const withTargets = new Set(targets.map((t) => t.restaurantId));
    return coveredLocales.filter((l) => !withTargets.has(l.id));
  }, [scope, targets, coveredLocales]);

  const coveredTargetsCount = targets.filter((t) => coveredLocaleIds.has(t.restaurantId)).length;
  const linkedCount = options.canViewCustomers ? customerPhones.length : (detail?.linkedCustomersCount ?? 0);

  const parsedValue = Number(valueInput);
  const valueCentsOrPercent =
    Number.isFinite(parsedValue) && parsedValue > 0
      ? kind === "percent"
        ? Math.round(parsedValue)
        : Math.round(parsedValue * 100)
      : 0;
  const parsedCapCents =
    kind === "percent" && capPesos.trim() !== "" && Number(capPesos) > 0 ? Math.round(Number(capPesos) * 100) : null;
  const parsedMinCents =
    minOrderPesos.trim() !== "" && Number(minOrderPesos) > 0 ? Math.round(Number(minOrderPesos) * 100) : null;
  const parsedMaxUses = maxUsesInput.trim() !== "" ? Math.round(Number(maxUsesInput)) : null;
  const parsedMaxPerCustomer =
    maxPerCustomerInput.trim() !== "" ? Math.round(Number(maxPerCustomerInput)) : null;

  function toggleLocale(localeId: string) {
    setSelectedLocales((prev) =>
      prev.includes(localeId) ? prev.filter((id) => id !== localeId) : [...prev, localeId],
    );
  }

  function toggleCategoryTarget(restaurantId: string, categoryId: string) {
    const key = targetKey({ restaurantId, categoryId, productId: null });
    setTargets((prev) =>
      prev.some((t) => targetKey(t) === key)
        ? prev.filter((t) => targetKey(t) !== key)
        : [...prev, { restaurantId, categoryId, productId: null }],
    );
  }

  function toggleProductTarget(restaurantId: string, productId: string, productName: string, categoryName: string) {
    const key = targetKey({ restaurantId, productId, categoryId: null });
    const exists = targetKeys.has(key);
    setSuggestion(null);
    if (exists) {
      setTargets((prev) => prev.filter((t) => targetKey(t) !== key));
      return;
    }
    setTargets((prev) => [...prev, { restaurantId, productId, categoryId: null }]);
    if (options && multiLocale) {
      const matches = findCrossLocaleProductMatches(
        options.locales,
        restaurantId,
        productName,
        categoryName,
        coveredLocaleIds,
        new Set([...selectedProductIds, productId]),
      );
      if (matches.length > 0) setSuggestion({ productName, matches });
    }
  }

  function toggleCustomerPhone(phone: string) {
    setCustomerPhones((prev) => (prev.includes(phone) ? prev.filter((p) => p !== phone) : [...prev, phone]));
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    const payload = {
      code: normalizeCouponCode(code),
      kind,
      value: valueCentsOrPercent,
      capCents: parsedCapCents,
      scope,
      audience,
      allLocales: multiLocale ? allLocales : true,
      restaurantIds: multiLocale && !allLocales ? selectedLocales : [],
      targets: scope === "items" ? targets.filter((t) => coveredLocaleIds.has(t.restaurantId)) : [],
      customerPhones: audience === "linked" ? customerPhones : [],
      minOrderCents: parsedMinCents,
      maxUses: parsedMaxUses,
      maxUsesPerCustomer: parsedMaxPerCustomer,
      startsAt: startsAt || null,
      endsAt: endsAt || null,
      active,
    };

    const parsed = createCouponSchema.safeParse(payload);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Revisá los datos del cupón.");
      return;
    }

    try {
      if (isEdit && id) {
        const patch = locked
          ? {
              allLocales: payload.allLocales,
              restaurantIds: payload.restaurantIds,
              targets: payload.targets,
              ...(options?.canViewCustomers && audience === "linked" ? { customerPhones: payload.customerPhones } : {}),
              minOrderCents: payload.minOrderCents,
              maxUses: payload.maxUses,
              maxUsesPerCustomer: payload.maxUsesPerCustomer,
              startsAt: payload.startsAt,
              endsAt: payload.endsAt,
              active: payload.active,
            }
          : // Without `customers.view` the links are unknown here: leave them as they are.
            { ...payload, customerPhones: options.canViewCustomers ? payload.customerPhones : undefined };
        const updated = await updateMutation.mutateAsync(patch);
        toast.success(`Cupón ${updated.code} actualizado`);
        navigate(`/cupones/${updated.id}`);
      } else {
        const created = await createMutation.mutateAsync(payload);
        toast.success(`Cupón ${created.code} creado`);
        navigate(`/cupones/${created.id}`);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No pudimos guardar el cupón. Probá de nuevo.");
    }
  }

  const saving = createMutation.isPending || updateMutation.isPending;

  return (
    <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <Link to={isEdit && id ? `/cupones/${id}` : "/cupones"} className="text-xs font-bold text-link hover:underline">
            ← Volver
          </Link>
          <h1 className="m-0 mt-1 font-display text-2xl font-extrabold text-ink">
            {isEdit ? `Editar ${detail?.code ?? "cupón"}` : "Nuevo cupón"}
          </h1>
        </div>
      </div>

      {locked && (
        <Notice tone="info">
          Este cupón ya se usó en un pedido. El código, tipo, valor, tope, alcance y público quedaron fijos; podés editar fechas, límites, locales, productos y clientes.
        </Notice>
      )}

      <form onSubmit={(e) => void handleSubmit(e)} className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex flex-col gap-5">
          {/* 1. Código y descuento */}
          <section className="flex flex-col gap-4 rounded-2xl border border-line bg-white p-5">
            <h2 className="m-0 font-display text-lg font-extrabold">Código y descuento</h2>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="coupon-code" className="text-[13px] font-bold">
                Código
              </label>
              <div className="flex gap-2">
                <Input
                  id="coupon-code"
                  value={code}
                  disabled={locked}
                  onChange={(e) => setCode(e.target.value.toUpperCase())}
                  placeholder="PROMO-20"
                  maxLength={20}
                  className="font-mono uppercase"
                  required
                />
                {!locked && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setCode(generateCouponCode())}
                    className="shrink-0 px-4 text-sm"
                  >
                    Generar
                  </Button>
                )}
              </div>
              <span className="text-xs text-muted">De 3 a 20 caracteres: letras sin tilde ni ñ, números y guiones.</span>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-1.5">
                <span className="text-[13px] font-bold">Tipo de descuento</span>
                <div className="flex gap-2">
                  {(["percent", "fixed"] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      disabled={locked}
                      aria-pressed={kind === k}
                      onClick={() => setKind(k)}
                      className={cn(
                        "min-h-11 min-w-0 flex-1 cursor-pointer rounded-xl border px-2 text-sm font-bold disabled:cursor-not-allowed disabled:opacity-60",
                        kind === k ? "border-primary bg-primary-soft text-ink" : "border-line bg-white text-ink",
                      )}
                    >
                      {k === "percent" ? "Porcentaje" : "Monto fijo"}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="coupon-value" className="text-[13px] font-bold">
                  {kind === "percent" ? "Porcentaje (1 a 100)" : "Monto en pesos"}
                </label>
                <Input
                  id="coupon-value"
                  type="number"
                  min={1}
                  max={kind === "percent" ? 100 : 10000000}
                  disabled={locked}
                  value={valueInput}
                  onChange={(e) => setValueInput(e.target.value)}
                  required
                />
              </div>
            </div>

            {kind === "percent" && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor="coupon-cap" className="text-[13px] font-bold">
                  Tope de descuento en pesos (opcional)
                </label>
                <Input
                  id="coupon-cap"
                  type="number"
                  min={1}
                  disabled={locked}
                  placeholder="Sin tope"
                  value={capPesos}
                  onChange={(e) => setCapPesos(e.target.value)}
                />
              </div>
            )}
          </section>

          {/* 2. Dónde vale (only shown when > 1 locale) */}
          {multiLocale && options && (
            <section className="flex flex-col gap-3 rounded-2xl border border-line bg-white p-5">
              <h2 className="m-0 font-display text-lg font-extrabold">Dónde vale</h2>
              {options.canSelectAllLocales && (
                <label className="flex min-h-10 cursor-pointer items-center gap-2.5 text-sm font-semibold">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={allLocales}
                    onChange={(e) => {
                      setAllLocales(e.target.checked);
                      if (!e.target.checked && selectedLocales.length === 0) {
                        setSelectedLocales(options.locales.filter((l) => !l.paused).map((l) => l.id));
                      }
                    }}
                  />
                  Todos los locales (incluye los que crees después)
                </label>
              )}
              {!allLocales && (
                <div className="flex flex-col gap-2">
                  {options.locales.map((loc) => (
                    <label
                      key={loc.id}
                      className={cn(
                        "flex min-h-10 items-center gap-2.5 rounded-xl border border-line px-3 py-2 text-sm",
                        loc.paused ? "cursor-not-allowed bg-bg/60 text-muted" : "cursor-pointer bg-white",
                      )}
                    >
                      <input
                        type="checkbox"
                        className="size-4 accent-primary"
                        disabled={loc.paused}
                        checked={selectedLocales.includes(loc.id)}
                        onChange={() => toggleLocale(loc.id)}
                      />
                      <span className="font-semibold">{loc.name}</span>
                      {loc.paused && <Badge tone="subtle">Pausado</Badge>}
                    </label>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* 3. Sobre qué se aplica */}
          <section className="flex flex-col gap-4 rounded-2xl border border-line bg-white p-5">
            <h2 className="m-0 font-display text-lg font-extrabold">Sobre qué se aplica</h2>
            <div className="flex gap-2">
              {(["all", "items"] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  disabled={locked}
                  aria-pressed={scope === s}
                  onClick={() => setScope(s)}
                  className={cn(
                    "min-h-11 min-w-0 flex-1 cursor-pointer rounded-xl border px-2 text-sm font-bold disabled:cursor-not-allowed disabled:opacity-60",
                    scope === s ? "border-primary bg-primary-soft text-ink" : "border-line bg-white text-ink",
                  )}
                >
                  {s === "all" ? "Toda la compra" : "Algunos productos o categorías"}
                </button>
              ))}
            </div>

            {scope === "items" && (
              <div className="flex flex-col gap-3">
                {suggestion && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/40 bg-primary-soft/60 p-3 text-sm">
                    <span>
                      <strong>{suggestion.productName}</strong> también está en{" "}
                      {suggestion.matches.map((m) => m.restaurantName).join(", ")}.
                    </span>
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        className="min-h-9 px-3 text-xs"
                        onClick={() => {
                          setTargets((prev) => [
                            ...prev,
                            ...suggestion.matches.map((m) => ({
                              restaurantId: m.restaurantId,
                              productId: m.productId,
                              categoryId: null,
                            })),
                          ]);
                          setSuggestion(null);
                        }}
                      >
                        Marcar también
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        className="min-h-9 px-3 text-xs"
                        onClick={() => setSuggestion(null)}
                      >
                        Ignorar
                      </Button>
                    </div>
                  </div>
                )}

                {localesWithoutTargets.length > 0 && (
                  <Notice tone="warning">
                    {localesWithoutTargets.map((l) => `${l.name}: ningún producto`).join(" · ")}
                  </Notice>
                )}

                <div className="flex max-h-80 flex-col gap-4 overflow-y-auto rounded-xl border border-line p-3">
                  {coveredLocales.map((loc) => (
                    <div key={loc.id} className="flex flex-col gap-2">
                      {multiLocale && (
                        <h3 className="m-0 border-b border-line pb-1 text-xs font-extrabold uppercase tracking-wide text-muted">
                          {loc.name}
                        </h3>
                      )}
                      {loc.categories.length === 0 ? (
                        <p className="m-0 text-xs text-muted">Este local todavía no tiene productos.</p>
                      ) : (
                        loc.categories.map((cat) => {
                          const catChecked = targetKeys.has(
                            targetKey({ restaurantId: loc.id, categoryId: cat.id, productId: null }),
                          );
                          return (
                            <div key={cat.id} className="flex flex-col gap-1">
                              <label className="flex cursor-pointer items-center gap-2 text-sm font-bold text-ink">
                                <input
                                  type="checkbox"
                                  className="size-4 accent-primary"
                                  checked={catChecked}
                                  onChange={() => toggleCategoryTarget(loc.id, cat.id)}
                                />
                                <span>Categoría: {cat.name}</span>
                              </label>
                              <div className="ml-6 flex flex-col gap-1">
                                {cat.products.map((prod) => {
                                  const prodChecked = catChecked || targetKeys.has(
                                    targetKey({ restaurantId: loc.id, productId: prod.id, categoryId: null }),
                                  );
                                  return (
                                    <label
                                      key={prod.id}
                                      className={cn(
                                        "flex items-center justify-between gap-2 text-sm text-ink",
                                        catChecked ? "cursor-not-allowed opacity-60" : "cursor-pointer",
                                      )}
                                    >
                                      <span className="flex items-center gap-2">
                                        <input
                                          type="checkbox"
                                          className="size-4 accent-primary"
                                          checked={prodChecked}
                                          disabled={catChecked}
                                          onChange={() => toggleProductTarget(loc.id, prod.id, prod.name, cat.name)}
                                        />
                                        <span>{prod.name}</span>
                                      </span>
                                      <span className="text-xs text-muted">{formatArs(prod.priceCents)}</span>
                                    </label>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* 4. Quién puede usarlo */}
          <section className="flex flex-col gap-4 rounded-2xl border border-line bg-white p-5">
            <h2 className="m-0 font-display text-lg font-extrabold">Quién puede usarlo</h2>
            <div className="flex gap-2">
              {(["everyone", "linked"] as const).map((a) => (
                <button
                  key={a}
                  type="button"
                  disabled={locked}
                  aria-pressed={audience === a}
                  onClick={() => setAudience(a)}
                  className={cn(
                    "min-h-11 min-w-0 flex-1 cursor-pointer rounded-xl border px-2 text-sm font-bold disabled:cursor-not-allowed disabled:opacity-60",
                    audience === a ? "border-primary bg-primary-soft text-ink" : "border-line bg-white text-ink",
                  )}
                >
                  {a === "everyone" ? "Todos" : "Solo clientes vinculados"}
                </button>
              ))}
            </div>

            {audience === "linked" &&
              (!options?.canViewCustomers ? (
                <Notice tone="info">
                  No tenés permiso para ver clientes. Podés crear el cupón y alguien con acceso a Clientes podrá vincularlos.
                </Notice>
              ) : (
                <div className="flex flex-col gap-3">
                  <Input
                    type="search"
                    placeholder="Buscar cliente por nombre o teléfono…"
                    value={customerSearch}
                    onChange={(e) => setCustomerSearch(e.target.value)}
                  />
                  {customerPhones.length > 0 && (
                    <div className="text-xs font-bold text-ink">
                      {customerPhones.length}{" "}
                      {customerPhones.length === 1 ? "cliente seleccionado" : "clientes seleccionados"}
                    </div>
                  )}
                  <div className="flex max-h-64 flex-col gap-3 overflow-y-auto rounded-xl border border-line p-3">
                    {customersQuery.isLoading || customersQuery.isPlaceholderData ? (
                      <SkeletonList label="Buscando clientes" rows={3} />
                    ) : customersByLocale.length === 0 ? (
                      <p className="m-0 text-xs text-muted">No encontramos clientes.</p>
                    ) : (
                      customersByLocale.map(([locId, group]) => (
                        <div key={locId} className="flex flex-col gap-1.5">
                          {multiLocale && (
                            <h3 className="m-0 border-b border-line pb-1 text-xs font-extrabold uppercase tracking-wide text-muted">
                              {group.restaurantName}
                            </h3>
                          )}
                          {group.items.map((c) => (
                            <label
                              key={`${locId}-${c.phone}`}
                              className="flex cursor-pointer items-center justify-between gap-2 text-sm"
                            >
                              <span className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  className="size-4 accent-primary"
                                  checked={customerPhones.includes(c.phone)}
                                  onChange={() => toggleCustomerPhone(c.phone)}
                                />
                                <span className="font-semibold">{c.name}</span>
                              </span>
                              <span className="text-xs text-muted">{formatCustomerPhone(c.phone)}</span>
                            </label>
                          ))}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              ))}
          </section>

          {/* 5. Límites y fechas */}
          <section className="flex flex-col gap-4 rounded-2xl border border-line bg-white p-5">
            <h2 className="m-0 font-display text-lg font-extrabold">Límites y fechas</h2>
            <div className="grid items-end gap-3 sm:grid-cols-3 lg:grid-cols-1 xl:grid-cols-3">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="coupon-max-uses" className="text-[13px] font-bold">
                  Usos totales (opcional)
                </label>
                <Input
                  id="coupon-max-uses"
                  type="number"
                  min={detail?.usedCount ?? 1}
                  placeholder="Ilimitados"
                  value={maxUsesInput}
                  onChange={(e) => setMaxUsesInput(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <label htmlFor="coupon-per-customer" className="text-[13px] font-bold">
                  Usos por cliente
                </label>
                <Input
                  id="coupon-per-customer"
                  type="number"
                  min={1}
                  placeholder="Ilimitados"
                  value={maxPerCustomerInput}
                  onChange={(e) => setMaxPerCustomerInput(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <label htmlFor="coupon-min-order" className="text-[13px] font-bold">
                  Compra mínima $ (opcional)
                </label>
                <Input
                  id="coupon-min-order"
                  type="number"
                  min={1}
                  placeholder="Sin mínimo"
                  value={minOrderPesos}
                  onChange={(e) => setMinOrderPesos(e.target.value)}
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="coupon-starts" className="text-[13px] font-bold">
                  Desde (opcional)
                </label>
                <Input
                  id="coupon-starts"
                  type="date"
                  value={startsAt}
                  onChange={(e) => setStartsAt(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <label htmlFor="coupon-ends" className="text-[13px] font-bold">
                  Hasta (opcional)
                </label>
                <Input id="coupon-ends" type="date" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} />
              </div>
            </div>

            <div className="flex items-center justify-between rounded-xl border border-line bg-bg/50 px-3.5 py-2.5">
              <span className="text-sm font-semibold">Cupón activo</span>
              <Switch checked={active} onCheckedChange={setActive} aria-label="Cupón activo" />
            </div>
          </section>
        </div>

        {/* Live summary */}
        <aside className="flex h-fit flex-col gap-4 rounded-2xl border border-line bg-white p-5 lg:sticky lg:top-6">
          <h2 className="m-0 font-display text-base font-extrabold">Resumen en vivo</h2>
          <div className="rounded-xl border border-dashed border-primary/50 bg-primary-soft/40 p-3.5 text-center">
            <div className="font-mono text-lg font-extrabold text-ink">{normalizeCouponCode(code) || "TU-CODIGO"}</div>
            <div className="mt-1 text-sm font-bold text-primary">
              {valueCentsOrPercent > 0
                ? couponSummary({ kind, value: valueCentsOrPercent, capCents: parsedCapCents })
                : "Definí el descuento"}
            </div>
          </div>

          <dl className="m-0 flex flex-col gap-2 text-sm">
            <div className="flex justify-between gap-2">
              <dt className="text-muted">Alcance</dt>
              <dd className="m-0 text-right font-semibold">
                {scope === "all" ? "Toda la compra" : `${coveredTargetsCount} ${coveredTargetsCount === 1 ? "seleccionado" : "seleccionados"}`}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted">Público</dt>
              <dd className="m-0 text-right font-semibold">
                {audience === "everyone"
                  ? "Todos"
                  : `${linkedCount} ${linkedCount === 1 ? "cliente vinculado" : "clientes vinculados"}`}
              </dd>
            </div>
            {multiLocale && (
              <div className="flex justify-between gap-2">
                <dt className="text-muted">Locales</dt>
                <dd className="m-0 text-right font-semibold">
                  {allLocales ? "Todos" : `${selectedLocales.length} de ${options.locales.length}`}
                </dd>
              </div>
            )}
            <div className="flex justify-between gap-2">
              <dt className="text-muted">Usos totales</dt>
              <dd className="m-0 text-right font-semibold">{parsedMaxUses ?? "Ilimitados"}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted">Por cliente</dt>
              <dd className="m-0 text-right font-semibold">{parsedMaxPerCustomer ?? "Ilimitados"}</dd>
            </div>
            {parsedMinCents && (
              <div className="flex justify-between gap-2">
                <dt className="text-muted">Compra mínima</dt>
                <dd className="m-0 text-right font-semibold">{formatArs(parsedMinCents)}</dd>
              </div>
            )}
            {(startsAt || endsAt) && (
              <div className="flex justify-between gap-2">
                <dt className="text-muted">Vigencia</dt>
                <dd className="m-0 text-right font-semibold">
                  {formatCouponDates(startsAt || null, endsAt || null)}
                </dd>
              </div>
            )}
          </dl>

          {error && <Notice tone="error">{error}</Notice>}

          <Button type="submit" disabled={saving} loading={saving} className="min-h-12 w-full text-sm font-bold">
            {saving ? "Guardando…" : isEdit ? "Guardar cambios" : "Crear cupón"}
          </Button>
        </aside>
      </form>
    </div>
  );
}
