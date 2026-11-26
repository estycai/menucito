import type { ReactNode } from "react";
import { BrandLogo } from "@/components/BrandLogo";

/** Ticket lines of the brand panel (brand/manual.html, "Del feed a la web"). */
const TICKET_ITEMS: Array<[number, string, string]> = [
  [1, "Milanesa napolitana", "$14.900"],
  [2, "Empanada de carne", "$5.200"],
  [1, "Flan mixto", "$4.800"],
];

/** Split layout: Birome brand panel with the order ticket on the left, content on the right. */
export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-wrap bg-bg text-ink">
      <aside className="box-border flex min-w-0 flex-[1_1_440px] flex-col justify-between gap-10 overflow-hidden bg-primary p-8 text-bg sm:p-14">
        <BrandLogo className="h-8 self-start text-bg" />
        <div className="flex max-w-[480px] flex-col gap-5">
          <h2 className="m-0 font-display text-[36px] leading-[1.02] font-extrabold [font-stretch:125%] sm:text-[46px]">
            Tu carta en un link. El pedido, por WhatsApp.
          </h2>
          <p className="m-0 text-[17px] leading-normal text-bg/85">
            Cargá la carta una vez, compartí el link o el QR y recibí cada pedido ya escrito.
          </p>
        </div>
        <AuthTicket />
        <span className="font-mono text-[13px] tracking-[0.06em] text-bg/80 uppercase">Sin comisión por pedido</span>
      </aside>
      <main className="box-border flex min-w-0 flex-[1_1_440px] items-center justify-center px-6 py-14 sm:px-8">
        <div className="flex w-full max-w-[400px] flex-col gap-5">{children}</div>
      </main>
    </div>
  );
}

/** The brand's order ticket with the "Pagado" stamp; decorative, hidden on short layouts. */
function AuthTicket() {
  return (
    <div aria-hidden="true" className="relative mb-6 hidden w-full max-w-[360px] rotate-[-1.5deg] lg:block">
      <div className="bg-bg px-5 pt-4 pb-5 font-mono text-[13px] leading-relaxed text-ink shadow-[0_18px_30px_rgba(18,21,40,0.25)]">
        <div className="flex justify-between">
          <span>PEDIDO #0214</span>
          <span>21:34</span>
        </div>
        <div className="opacity-70">Delivery · Av. San Juan 2130</div>
        <hr className="my-2.5 border-0 border-t-2 border-dashed border-ink/30" />
        {TICKET_ITEMS.map(([quantity, name, price]) => (
          <div key={name} className="flex items-baseline gap-2">
            <span className="w-[2.2ch]">{quantity}</span>
            <span>{name}</span>
            <span className="flex-1 -translate-y-1 border-b-2 border-dotted border-ink/30" />
            <span>{price}</span>
          </div>
        ))}
        <hr className="my-2.5 border-0 border-t-2 border-dashed border-ink/30" />
        <div className="flex items-baseline gap-2 font-semibold">
          <span>TOTAL</span>
          <span className="flex-1 -translate-y-1 border-b-2 border-dotted border-ink/30" />
          <span>$24.900</span>
        </div>
      </div>
      <span className="absolute -right-6 -bottom-9 rotate-[-9deg] rounded-[4px] border-[3px] border-sello px-3 py-1 font-display text-[26px] font-black tracking-[0.04em] text-sello uppercase outline-[1.5px] outline-offset-[3px] outline-sello [font-stretch:125%] outline-solid">
        Pagado
      </span>
    </div>
  );
}

export function PageTitle({ children }: { children: ReactNode }) {
  return <h1 className="m-0 font-display text-[30px] leading-tight font-extrabold">{children}</h1>;
}

type NoticeTone = "info" | "error" | "success" | "warning";

const NOTICE_STYLES: Record<NoticeTone, string> = {
  info: "border-line bg-white text-muted",
  error: "border-danger/30 bg-danger/5 text-danger",
  success: "border-success/30 bg-success-soft font-bold text-success",
  warning: "border-warning/30 bg-warning-soft text-warning",
};

/** Check (success) and triangle (warning) icons; `error` and `info` have none. */
function NoticeIcon({ tone }: { tone: "success" | "warning" }) {
  return (
    <svg viewBox="0 0 24 24" className="mt-px size-5 shrink-0" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {tone === "success" ? (
        <path d="M5 12.5l4.5 4.5L19 7.5" />
      ) : (
        <>
          <path d="M12 3.5l9.5 16.5h-19z" />
          <path d="M12 10v4.5M12 17.5v.01" />
        </>
      )}
    </svg>
  );
}

/** Inline message. Errors are announced at once (`alert`); every other tone is a polite `status`. */
export function Notice({ tone = "info", children }: { tone?: NoticeTone; children: ReactNode }) {
  const icon = tone === "success" || tone === "warning";
  return (
    <p
      role={tone === "error" ? "alert" : "status"}
      className={`m-0 rounded-xl border px-4 py-3 text-sm ${NOTICE_STYLES[tone]} ${icon ? "flex items-start gap-2.5" : ""}`}
    >
      {icon && <NoticeIcon tone={tone} />}
      <span className="min-w-0">{children}</span>
    </p>
  );
}
