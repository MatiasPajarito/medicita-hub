import { createFileRoute } from "@tanstack/react-router";
import { AdminMetricsPanel } from "@/components/medicita/admin-metrics-panel";
import { requireRole } from "@/lib/route-guards";

export const Route = createFileRoute("/admin/metricas")({
  beforeLoad: async () => {
    await requireRole(["admin"]);
  },
  head: () => ({
    meta: [
      { title: "Ocupación y asistencia — Panel Admin MediCita" },
      {
        name: "description",
        content:
          "Métricas de ocupación por médico y especialidad, y citas atendidas, canceladas e inasistencias.",
      },
      { property: "og:title", content: "Ocupación y asistencia — Panel Admin MediCita" },
      {
        property: "og:description",
        content: "Indicadores de gestión clínica y reporte de inasistencias.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: AdminMetricsPanel,
});
