import type { AppRole } from "@/hooks/useUserRole";

/**
 * COULD-20 — Manuales de usuario publicados en el pie de página.
 * Los PDFs viven en `public/manuales/` y se sirven como archivos estáticos.
 */
export type ManualLink = {
  id: "patient" | "doctor" | "operations";
  label: string;
  href: string;
};

export const MANUALS: Record<ManualLink["id"], ManualLink> = {
  patient: {
    id: "patient",
    label: "Manual del paciente",
    href: "/manuales/Manual-de-Paciente-MediCita.pdf",
  },
  doctor: {
    id: "doctor",
    label: "Manual del médico",
    href: "/manuales/Manual-de-Medico-MediCita.pdf",
  },
  operations: {
    id: "operations",
    label: "Guía operativa",
    href: "/manuales/Guia-Operativa-Recepcion-y-Administracion-MediCita.pdf",
  },
};

/** Manuales que se muestran según el rol. Visitantes sin sesión ven el del paciente. */
export function manualsForRole(role: AppRole | null | undefined): ManualLink[] {
  switch (role) {
    case "admin":
      return [MANUALS.operations, MANUALS.doctor, MANUALS.patient];
    case "recepcion":
      return [MANUALS.operations];
    case "doctor":
      return [MANUALS.doctor];
    default:
      return [MANUALS.patient];
  }
}
