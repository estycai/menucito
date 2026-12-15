import { useEffect, useRef, useState } from "preact/hooks";
import {
  ADDRESS_LABELS,
  ADDRESS_LABEL_TEXT,
  ADDRESS_MAX_LENGTH,
  BETWEEN_STREETS_MAX_LENGTH,
  DELIVERY_UNIT_MAX_LENGTH,
  LOCALITY_MAX_LENGTH,
  LOCATION_MESSAGES,
  PLACE_QUERY_MAX_LENGTH,
  isManualDelivery,
  type AddressLabel,
  type LatLng,
  type OrderDelivery,
  type PlaceResult,
  type PlaceSuggestion,
} from "@menucito/shared";
import { readAddress, writeAddress } from "../lib/address-store";
import { browserStorage } from "../lib/cart-store";
import {
  ADDRESS_SEARCH_MESSAGES,
  addressLines,
  addressSearchErrorMessage,
  getPlace,
  highlightSegments,
  reversePlace,
  sameSpot,
  searchPlaces,
  toManualOrderDelivery,
  toOrderDelivery,
} from "../lib/delivery-address";
import { newToken } from "../lib/order-attempt";
import { useModalDialog } from "../lib/use-modal-dialog";
import { useDeliveryQuote } from "../lib/use-delivery-quote";
import { AddressMap } from "./AddressMap";
import { useBackdropClose } from "../lib/backdrop-close";

interface AddressDialogProps {
  apiUrl: string;
  slug: string;
  /** The store, where the map opens when there is no address yet. */
  origin: LatLng;
  /** The address confirmed before, if any: the map opens on it and its details are kept. */
  initial: OrderDelivery | null;
  /** Products subtotal, to quote the chosen address before it is confirmed. */
  subtotalCents: number;
  /** Called for every way of closing, including Escape. Idempotent. */
  onClose: () => void;
  onConfirm: (address: OrderDelivery) => void;
}

/**
 * - `search`: street and number, then up to 5 Google results;
 * - `map`: drag the map under a fixed pin to locate or refine the address;
 * - `details`: the chosen address plus label, cross streets and floor;
 * - `manual`: fallback when the store reached its daily Places limit (fee confirmed via WhatsApp).
 */
type View = "search" | "map" | "details" | "manual";

type PinState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; place: PlaceResult }
  | { status: "error"; message: string };

const TITLES: Record<View, string> = {
  search: "Dirección de entrega",
  map: "Mové el mapa hasta tu puerta",
  details: "Tu dirección",
  manual: "Escribí tu dirección",
};

function placeFromDelivery(delivery: OrderDelivery | null): PlaceResult | null {
  if (!delivery || isManualDelivery(delivery)) return null;
  return {
    placeId: delivery.placeId ?? "",
    formattedAddress: delivery.formattedAddress,
    locality: delivery.locality,
    lat: delivery.lat,
    lng: delivery.lng,
  };
}

function manualStreetFromDelivery(delivery: OrderDelivery | null): string {
  if (!delivery || !isManualDelivery(delivery)) return "";
  if (delivery.locality && delivery.formattedAddress.endsWith(`, ${delivery.locality}`)) {
    return delivery.formattedAddress.slice(0, -delivery.locality.length - 2);
  }
  return delivery.formattedAddress;
}

/**
 * Address picker of stores in `zones` mode, on a native modal `<dialog>` (like the ingredient sheet).
 * One Google session token covers a search flow: the autocomplete calls and the details of the chosen
 * result; a new flow starts after a result is resolved.
 */
export function AddressDialog({ apiUrl, slug, origin, initial, subtotalCents, onClose, onConfirm }: AddressDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const session = useRef(newToken());
  useModalDialog(dialogRef);

  const [starting] = useState<OrderDelivery | null>(() => initial ?? readAddress(browserStorage()));
  const initialPlace = placeFromDelivery(starting);

  const [view, setView] = useState<View>(() =>
    starting ? (isManualDelivery(starting) ? "manual" : "details") : "search",
  );
  const [mapReturnView, setMapReturnView] = useState<"search" | "details">("search");
  const [query, setQuery] = useState("");
  const [searchedQuery, setSearchedQuery] = useState("");
  const [results, setResults] = useState<PlaceSuggestion[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [searchError, setSearchError] = useState("");

  const [place, setPlace] = useState<PlaceResult | null>(initialPlace);
  const [pin, setPin] = useState<PinState>({ status: "idle" });
  const [mapFailed, setMapFailed] = useState(false);
  const lastReversed = useRef<LatLng | null>(null);
  const reverseSeq = useRef(0);

  const [label, setLabel] = useState<AddressLabel | null>(starting?.label ?? null);
  const [betweenStreets, setBetweenStreets] = useState(starting?.betweenStreets ?? "");
  const [unit, setUnit] = useState(starting?.unit ?? "");

  const [manualStreet, setManualStreet] = useState(() => manualStreetFromDelivery(starting));
  const [manualLocality, setManualLocality] = useState(() =>
    starting && isManualDelivery(starting) ? (starting.locality ?? "") : "",
  );
  const [manualError, setManualError] = useState<{ street?: string; locality?: string }>({});

  // Coverage of the chosen address, known before confirming it: out of coverage it cannot be confirmed.
  const { quote, retry: retryQuote } = useDeliveryQuote({
    apiUrl,
    slug,
    point: place,
    subtotalCents,
    enabled: view === "details",
  });
  const outOfCoverage = quote.status === "ready" && !quote.quote.covered;

  // Each view announces itself: focus moves to its title. On open, `showModal()` focuses the first
  // focusable element (the close button), so a dialog that opens on `search` moves focus to its input.
  const queryRef = useRef<HTMLInputElement>(null);
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      if (view === "search") queryRef.current?.focus();
      return;
    }
    titleRef.current?.focus();
  }, [view]);

  const close = () => {
    dialogRef.current?.close();
    onClose();
  };

  const enterManual = (prefillStreet = "") => {
    if (prefillStreet && !manualStreet.trim()) setManualStreet(prefillStreet);
    setManualError({});
    setView("manual");
  };

  const search = async (event: Event) => {
    event.preventDefault();
    const text = query.trim();
    if (!text) {
      setSearchError(LOCATION_MESSAGES.placeQueryRequired);
      return;
    }
    setBusy(true);
    setSearchError("");
    const result = await searchPlaces(apiUrl, slug, text, session.current);
    setBusy(false);
    if (!result.ok) {
      if (result.code === "PLACES_DAILY_LIMIT") {
        enterManual(text);
        return;
      }
      setResults(null);
      setSearchError(addressSearchErrorMessage(result.code));
      return;
    }
    setSearchedQuery(text);
    setResults(result.data);
  };

  const choose = async (suggestion: PlaceSuggestion) => {
    setBusy(true);
    setSearchError("");
    const result = await getPlace(apiUrl, slug, suggestion.placeId, session.current);
    setBusy(false);
    if (!result.ok) {
      if (result.code === "PLACES_DAILY_LIMIT") {
        enterManual(suggestion.mainText);
        return;
      }
      setSearchError(addressSearchErrorMessage(result.code));
      return;
    }
    // The details call closed this search session; the next search starts a new one.
    session.current = newToken();
    setPlace(result.data);
    setView("details");
  };

  const reverse = async (point: LatLng) => {
    if (sameSpot(lastReversed.current, point)) return;
    lastReversed.current = point;
    const seq = ++reverseSeq.current;
    setPin({ status: "loading" });
    const result = await reversePlace(apiUrl, slug, point);
    // Only the answer for the latest map position counts.
    if (seq !== reverseSeq.current) return;
    if (result.ok) setPin({ status: "ready", place: result.data });
    else if (result.code === "PLACES_DAILY_LIMIT") {
      enterManual(query.trim());
    } else {
      setPin({
        status: "error",
        message: result.code === "PLACE_NOT_FOUND" ? ADDRESS_SEARCH_MESSAGES.pinNotFound : addressSearchErrorMessage(result.code),
      });
    }
  };

  const openMap = (from: "search" | "details") => {
    setMapReturnView(from);
    if (from === "details" && place) {
      // Already resolved at this spot: avoid a redundant reverse call until the diner drags the map.
      lastReversed.current = { lat: place.lat, lng: place.lng };
      setPin({ status: "ready", place });
    } else {
      lastReversed.current = null;
      setPin({ status: "idle" });
    }
    setMapFailed(false);
    setView("map");
  };

  const confirmPin = () => {
    if (pin.status !== "ready") return;
    setPlace(pin.place);
    setView("details");
  };

  const confirm = () => {
    if (!place || outOfCoverage) return;
    const delivery = toOrderDelivery(place, { label, betweenStreets, unit });
    writeAddress(browserStorage(), delivery);
    onConfirm(delivery);
    close();
  };

  const confirmManual = (event: Event) => {
    event.preventDefault();
    const street = manualStreet.trim();
    const locality = manualLocality.trim();
    const nextError: { street?: string; locality?: string } = {};
    if (!street) nextError.street = "Ingresá la calle y el número";
    if (!locality) nextError.locality = "Ingresá la localidad o barrio";
    if (nextError.street || nextError.locality) {
      setManualError(nextError);
      return;
    }
    onConfirm(toManualOrderDelivery({ street, locality, betweenStreets, unit }));
    close();
  };

  const startingPoint = starting && !isManualDelivery(starting) ? starting : null;
  const mapCenter: LatLng = place ?? startingPoint ?? origin;
  const titleId = "address-dialog-title";

  const backdropClose = useBackdropClose(close);
  return (
    <dialog
      ref={dialogRef}
      class="sheet address-dialog"
      aria-labelledby={titleId}
      onClose={onClose}
      {...backdropClose}
    >
      <div class="sheet-panel">
        <header class="sheet-header">
          <h2 class="sheet-title" id={titleId} ref={titleRef} tabIndex={-1}>
            {TITLES[view]}
          </h2>
          <button type="button" class="icon-button" aria-label="Cerrar" onClick={close}>
            <span aria-hidden="true">✕</span>
          </button>
        </header>

        {view === "search" && (
          <>
            <form class="address-search" noValidate onSubmit={search}>
              <div class="field">
                <label for="address-query">Calle y número</label>
                <input
                  ref={queryRef}
                  id="address-query"
                  type="text"
                  autoComplete="street-address"
                  maxLength={PLACE_QUERY_MAX_LENGTH}
                  value={query}
                  aria-invalid={searchError ? "true" : undefined}
                  aria-describedby="address-search-error"
                  onInput={(event) => setQuery(event.currentTarget.value)}
                />
              </div>
              <button type="submit" class="primary-button" disabled={busy}>
                {busy ? "Buscando…" : "Buscar dirección"}
              </button>
            </form>

            <p class="field-error" id="address-search-error" aria-live="polite">
              {searchError}
            </p>

            {results && (
              <div class="address-results" aria-live="polite">
                {results.length === 0 ? (
                  <p class="order-status">{ADDRESS_SEARCH_MESSAGES.noResults}</p>
                ) : (
                  <ul class="address-result-list">
                    {results.map((suggestion) => (
                      <li key={suggestion.placeId}>
                        <button type="button" class="address-result" disabled={busy} onClick={() => void choose(suggestion)}>
                          <span class="address-result-main">
                            {highlightSegments(suggestion.mainText, searchedQuery).map((segment, i) =>
                              segment.match ? <mark key={i}>{segment.text}</mark> : <span key={i}>{segment.text}</span>,
                            )}
                          </span>
                          {suggestion.secondaryText && <span class="address-result-secondary">{suggestion.secondaryText}</span>}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <p class="address-attribution">Resultados de Google Maps</p>
              </div>
            )}

            <button type="button" class="link-button address-map-link" onClick={() => openMap("search")}>
              ¿No encontrás tu dirección? Ubicala en el mapa
            </button>
          </>
        )}

        {view === "map" && (
          <>
            {mapFailed ? (
              <p class="field-error" role="alert">
                {ADDRESS_SEARCH_MESSAGES.mapFailed}
              </p>
            ) : (
              <>
                <AddressMap center={mapCenter} onIdle={(point) => void reverse(point)} onError={() => setMapFailed(true)} />
                <div class="address-card" aria-live="polite" aria-busy={pin.status === "ready" ? undefined : "true"}>
                  {pin.status === "ready" ? (
                    <AddressLines address={pin.place} />
                  ) : pin.status === "error" ? (
                    <span class="field-error">{pin.message}</span>
                  ) : (
                    <span class="address-card-loading">
                      <span class="spinner" aria-hidden="true" /> Buscando la dirección…
                    </span>
                  )}
                </div>
              </>
            )}

            <button type="button" class="primary-button" disabled={pin.status !== "ready"} onClick={confirmPin}>
              Usar esta ubicación
            </button>
            <button type="button" class="secondary-button" onClick={() => setView(mapReturnView)}>
              Volver
            </button>
          </>
        )}

        {view === "details" && place && (
          <>
            <div class="address-card">
              <AddressLines address={place} />
              <button
                type="button"
                class="text-button"
                aria-label="Cambiar la dirección"
                onClick={() => setView("search")}
              >
                Cambiar
              </button>
            </div>
            <AddressCoverage status={quote.status} covered={!outOfCoverage} onRetry={retryQuote} />

            <div class="field">
              <button type="button" class="secondary-button" onClick={() => openMap("details")}>
                Ajustar ubicación en el mapa
              </button>
              <p class="field-help">Opcional, si el pin no cae justo en tu casa</p>
            </div>

            <fieldset class="field">
              <legend>Etiqueta (opcional)</legend>
              <div class="choices">
                {ADDRESS_LABELS.map((option) => (
                  <button
                    type="button"
                    key={option}
                    class="choice label-chip"
                    aria-pressed={label === option ? "true" : "false"}
                    onClick={() => setLabel((current) => (current === option ? null : option))}
                  >
                    {ADDRESS_LABEL_TEXT[option]}
                  </button>
                ))}
              </div>
            </fieldset>

            <div class="field">
              <label for="address-between">¿Entre qué calles?</label>
              <input
                id="address-between"
                type="text"
                maxLength={BETWEEN_STREETS_MAX_LENGTH}
                value={betweenStreets}
                onInput={(event) => setBetweenStreets(event.currentTarget.value)}
              />
            </div>

            <div class="field">
              <label for="address-unit">Piso, depto o aclaración</label>
              <input
                id="address-unit"
                type="text"
                maxLength={DELIVERY_UNIT_MAX_LENGTH}
                value={unit}
                onInput={(event) => setUnit(event.currentTarget.value)}
              />
            </div>

            {outOfCoverage ? (
              <button type="button" class="primary-button" onClick={() => setView("search")}>
                Buscar otra dirección
              </button>
            ) : (
              <button type="button" class="primary-button" disabled={quote.status === "loading"} onClick={confirm}>
                Confirmar dirección
              </button>
            )}
          </>
        )}

        {view === "manual" && (
          <form class="address-search" noValidate onSubmit={confirmManual}>
            <p class="inline-notice" role="status">
              El local te confirma el costo del envío por WhatsApp.
            </p>

            <div class="field">
              <label for="address-manual-street">Calle y número</label>
              <input
                id="address-manual-street"
                type="text"
                autoComplete="street-address"
                maxLength={ADDRESS_MAX_LENGTH}
                value={manualStreet}
                required
                aria-required="true"
                aria-invalid={manualError.street ? "true" : undefined}
                aria-describedby={manualError.street ? "address-manual-street-error" : undefined}
                onInput={(event) => {
                  setManualStreet(event.currentTarget.value);
                  if (manualError.street) setManualError((prev) => ({ ...prev, street: undefined }));
                }}
              />
              {manualError.street && (
                <p class="field-error" id="address-manual-street-error" aria-live="polite">
                  {manualError.street}
                </p>
              )}
            </div>

            <div class="field">
              <label for="address-manual-locality">Localidad / barrio</label>
              <input
                id="address-manual-locality"
                type="text"
                autoComplete="address-level2"
                maxLength={LOCALITY_MAX_LENGTH}
                value={manualLocality}
                required
                aria-required="true"
                aria-invalid={manualError.locality ? "true" : undefined}
                aria-describedby={manualError.locality ? "address-manual-locality-error" : undefined}
                onInput={(event) => {
                  setManualLocality(event.currentTarget.value);
                  if (manualError.locality) setManualError((prev) => ({ ...prev, locality: undefined }));
                }}
              />
              {manualError.locality && (
                <p class="field-error" id="address-manual-locality-error" aria-live="polite">
                  {manualError.locality}
                </p>
              )}
            </div>

            <div class="field">
              <label for="address-manual-between">¿Entre qué calles?</label>
              <input
                id="address-manual-between"
                type="text"
                maxLength={BETWEEN_STREETS_MAX_LENGTH}
                value={betweenStreets}
                onInput={(event) => setBetweenStreets(event.currentTarget.value)}
              />
            </div>

            <div class="field">
              <label for="address-manual-unit">Piso, depto o aclaración</label>
              <input
                id="address-manual-unit"
                type="text"
                maxLength={DELIVERY_UNIT_MAX_LENGTH}
                value={unit}
                onInput={(event) => setUnit(event.currentTarget.value)}
              />
            </div>

            <button type="submit" class="primary-button">
              Confirmar dirección
            </button>
          </form>
        )}
      </div>
    </dialog>
  );
}

/** Whether the store delivers to the chosen address; a failed check does not block confirming it. */
function AddressCoverage({ status, covered, onRetry }: { status: string; covered: boolean; onRetry: () => void }) {
  if (status === "ready") {
    return covered ? (
      <p class="coverage-badge coverage-badge-ok" role="status">
        <span aria-hidden="true">●</span> ¡Llegamos a tu dirección!
      </p>
    ) : (
      <p class="coverage-notice-out" role="alert">
        No llegamos a esta dirección. Probá con otra o elegí retirar en el local.
      </p>
    );
  }
  if (status === "error") {
    return (
      <p class="coverage-badge coverage-badge-out" role="alert">
        No pudimos verificar si llegamos.{" "}
        <button type="button" class="link-button" onClick={onRetry}>
          Reintentar
        </button>
      </p>
    );
  }
  return (
    <p class="coverage-badge" role="status">
      <span class="spinner" aria-hidden="true" /> Verificando si llegamos…
    </p>
  );
}

function AddressLines({ address }: { address: Pick<OrderDelivery, "formattedAddress" | "locality"> }) {
  const { main, secondary } = addressLines(address);
  return (
    <span class="address-card-text">
      <strong class="address-card-main">{main}</strong>
      {secondary && <span class="address-card-secondary">{secondary}</span>}
    </span>
  );
}
