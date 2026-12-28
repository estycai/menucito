import { useEffect, useRef, useState } from "preact/hooks";
import { normalizeArWhatsapp, type CartLine, type CouponValidationResponse } from "@menucito/shared";
import { browserStorage } from "./cart-store";
import { clearSavedCoupon, couponCheckKey, readCouponFromSearch, readSavedCoupon, saveCoupon } from "./coupon-store";
import { couponMayApplyLater, couponRetryable, validatePublicCoupon } from "./order-api";

/** Groups quick quantity taps in one check: the API allows 10 per minute. */
const RECHECK_DELAY_MS = 500;
const RETRY_DELAY_MS = 10_000;

export interface CouponControl {
  /** What the code field holds. A rejected code stays there, so a linked one can be tried again. */
  input: string;
  setInput: (value: string) => void;
  applied: CouponValidationResponse | null;
  error: string | null;
  /** A code typed or linked is being checked for the first time. */
  checking: boolean;
  /** The applied discount belongs to an older cart or phone, so the total is not final yet. */
  pending: boolean;
  /** The page started with a linked or saved code. */
  fromLink: boolean;
  apply: (rawCode: string) => Promise<void>;
  remove: () => void;
}

/** Coupon of the order in progress: applies it, checks it again when the order changes and remembers it. */
export function useCoupon({
  slug,
  apiUrl,
  ready,
  lines,
  phone,
}: {
  slug: string;
  apiUrl: string;
  ready: boolean;
  lines: readonly CartLine[];
  phone: string;
}): CouponControl {
  const [applied, setApplied] = useState<CouponValidationResponse | null>(null);
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkedKey, setCheckedKey] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [fromLink, setFromLink] = useState(false);
  const bootstrapped = useRef(false);

  // A half-typed phone is no phone: it must not spend a check per keystroke.
  const validPhone = normalizeArWhatsapp(phone);
  const key = couponCheckKey(lines, validPhone);
  const pending = applied !== null && lines.length > 0 && checkedKey !== key;

  const validate = (code: string) =>
    validatePublicCoupon(apiUrl, slug, {
      code,
      items: lines.map((line) => ({
        productId: line.productId,
        variantId: line.variantId,
        quantity: line.quantity,
        addons: line.addons ?? [],
      })),
      phone: validPhone,
    });

  const apply = async (rawCode: string) => {
    const code = rawCode.trim();
    if (!code || lines.length === 0) return;
    setInput(code);
    setChecking(true);
    setError(null);
    const result = await validate(code);
    setChecking(false);
    if (result.ok) {
      setApplied(result.data);
      setCheckedKey(key);
      saveCoupon(browserStorage(), slug, result.data.code);
      return;
    }
    setError(result.message);
    if (!couponMayApplyLater(result)) clearSavedCoupon(browserStorage(), slug);
  };

  // Applies the linked or saved code once the cart is ready.
  useEffect(() => {
    if (bootstrapped.current || !ready || lines.length === 0) return;
    bootstrapped.current = true;
    const storage = browserStorage();
    const linked = readCouponFromSearch(window.location.search);
    const code = linked ?? readSavedCoupon(storage, slug);
    if (!code) return;
    if (linked) saveCoupon(storage, slug, linked);
    setFromLink(true);
    void apply(code);
  });

  const appliedCode = applied?.code ?? null;
  useEffect(() => {
    if (!appliedCode || !pending) return;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      void validate(appliedCode).then((result) => {
        if (cancelled) return;
        if (result.ok) {
          setApplied(result.data);
          setCheckedKey(key);
          setError(null);
        } else if (couponRetryable(result.code)) {
          setError(result.message);
          retryTimer = setTimeout(() => setRetry((count) => count + 1), RETRY_DELAY_MS);
        } else if (result.code === "COUPON_REJECTED") {
          setApplied(null);
          setInput(appliedCode);
          setError(result.message);
          if (!couponMayApplyLater(result)) clearSavedCoupon(browserStorage(), slug);
        } else {
          // The products themselves changed: sending the order explains it better than the coupon would.
          setCheckedKey(key);
        }
      });
    }, RECHECK_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      clearTimeout(retryTimer);
    };
  }, [appliedCode, pending, key, retry]);

  const remove = () => {
    setApplied(null);
    setInput("");
    setError(null);
    clearSavedCoupon(browserStorage(), slug);
  };

  return { input, setInput, applied, error, checking, pending, fromLink, apply, remove };
}
