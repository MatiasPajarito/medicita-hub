import { useEffect, useState } from "react";
import { FileText } from "lucide-react";
import { useUserRole } from "@/hooks/useUserRole";
import { manualsForRole } from "@/lib/manuals";

/**
 * Enlaces a los manuales de usuario (PDF) según el rol de la sesión.
 * Se muestra solo en el cliente, tras montarse, para no alterar la hidratación SSR.
 */
export function FooterManualLinks() {
  const { role, loading } = useUserRole();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  if (!mounted || loading) return null;

  return (
    <nav aria-label="Manuales de usuario" className="flex flex-wrap items-center gap-x-5 gap-y-2">
      {manualsForRole(role).map((manual) => (
        <a
          key={manual.id}
          href={manual.href}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 font-semibold text-primary underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <FileText className="size-3.5" aria-hidden="true" />
          {manual.label}
          <span className="sr-only"> (PDF, se abre en una pestaña nueva)</span>
        </a>
      ))}
    </nav>
  );
}
