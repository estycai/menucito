import type { WhatsappIntegration } from "@menucito/shared";
import { Switch } from "@/components/ui/switch";

/** What the two WhatsApp cards share. */

export function AutoSendRow({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-xl border border-line px-4 py-3">
      <div className="flex min-w-0 flex-col">
        <span className="text-sm font-bold text-ink">Enviar avisos automáticos al cambiar el estado</span>
        <span className="text-xs text-muted">{checked ? "Encendido" : "Apagado"}</span>
      </div>
      <Switch
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        aria-label="Enviar avisos automáticos al cambiar el estado"
      />
    </div>
  );
}

export function NoticeStats({ stats }: { stats: WhatsappIntegration["stats"] }) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-xs font-bold text-muted">Avisos de los últimos 30 días</span>
      <div className="grid grid-cols-3 gap-2">
        {[
          { label: "Enviados", value: stats.sent },
          { label: "Gratis", value: stats.free },
          { label: "Fallidos", value: stats.failed },
        ].map((stat) => (
          <div key={stat.label} className="rounded-xl border border-line bg-white px-3 py-2 text-center">
            <span className="block text-xl font-extrabold text-ink">{stat.value}</span>
            <span className="text-xs text-muted">{stat.label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
