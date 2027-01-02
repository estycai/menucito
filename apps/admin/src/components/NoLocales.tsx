import { BrandLogo } from "@/components/BrandLogo";
import { Button } from "@/components/ui/button";
import { useSignOut } from "@/lib/session";
import { useDocumentTitle } from "@/lib/use-document-title";

/** Full-screen state of a staff member with no locales assigned (403 `NO_LOCALES`). */
export function NoLocales() {
  const signOut = useSignOut();
  useDocumentTitle("Sin locales asignados");

  return (
    <main className="flex min-h-screen items-center justify-center bg-bg px-4 text-ink">
      <div className="flex w-full max-w-[440px] flex-col items-center gap-5 rounded-2xl border border-line bg-white p-8 text-center">
        <BrandLogo className="h-7 text-primary" />
        <h1 className="m-0 text-[17px] leading-snug font-bold">
          No tenés locales asignados. Hablá con el dueño.
        </h1>
        <Button type="button" variant="outline" disabled={signOut.isPending} loading={signOut.isPending} onClick={() => signOut.mutate()} className="px-6">
          Cerrar sesión
        </Button>
      </div>
    </main>
  );
}
