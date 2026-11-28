import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { AlertTriangle, BarChart3, CalendarCheck2, CalendarX2, UserX } from "lucide-react";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { PageHeading } from "@/components/medicita/page-heading";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  PERIOD_PRESETS,
  computeAdminMetrics,
  formatPercent,
  isValidRange,
  resolvePeriod,
  type AdminMetrics,
  type AppointmentAggregate,
  type MetricsCounts,
  type MetricsDoctor,
  type MetricsScheduleRule,
  type PeriodPreset,
} from "@/lib/admin-metrics";
import { clinicNow } from "@/lib/booking";
import { supabase } from "@/lib/supabase";
import { cn } from "@/lib/utils";

type PeriodChoice = PeriodPreset | "custom";

function translateMetricsError(error: unknown): string {
  if (error && typeof error === "object") {
    const { code, message } = error as { code?: unknown; message?: unknown };
    const text = typeof message === "string" ? message : "";
    if (code === "42501" || /row-level security|permission denied/i.test(text)) {
      return "No tienes permisos de administrador para ver estas métricas.";
    }
    if (code === "PGRST202" || /could not find the function/i.test(text)) {
      return "Falta aplicar la migración 20261128120000_admin_appointment_metrics en la base de datos.";
    }
    if (code === "22023") {
      return "El rango de fechas no es válido. El máximo es de 366 días.";
    }
    if (text) return text;
  }
  return "No pudimos cargar las métricas. Inténtalo nuevamente.";
}

async function fetchAdminMetrics(from: string, to: string): Promise<AdminMetrics> {
  const [doctorsRes, schedulesRes, metricsRes] = await Promise.all([
    supabase.from("doctors").select("id, full_name, specialty, is_active"),
    supabase
      .from("doctor_schedules")
      .select(
        "doctor_id, day_of_week, start_time, end_time, break_start, break_end, slot_duration_minutes, is_available",
      ),
    supabase.rpc("admin_appointment_metrics", { _from: from, _to: to }),
  ]);

  if (doctorsRes.error) throw doctorsRes.error;
  if (schedulesRes.error) throw schedulesRes.error;
  if (metricsRes.error) throw metricsRes.error;

  return computeAdminMetrics({
    doctors: (doctorsRes.data ?? []) as MetricsDoctor[],
    schedules: (schedulesRes.data ?? []) as MetricsScheduleRule[],
    aggregates: (metricsRes.data ?? []) as AppointmentAggregate[],
    from,
    to,
  });
}

const chartConfig = {
  attended: { label: "Atendidas", color: "var(--success)" },
  cancelled: { label: "Canceladas", color: "var(--destructive)" },
  noShows: { label: "Inasistencias", color: "var(--chart-4)" },
} satisfies ChartConfig;

function OccupancyBar({ rate }: { rate: number | null }) {
  if (rate === null) return <span className="text-muted-foreground">—</span>;
  const width = Math.min(100, Math.max(0, rate * 100));
  return (
    <div className="flex min-w-32 items-center gap-3">
      <div
        className="h-2 flex-1 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(width)}
        aria-label="Tasa de ocupación"
      >
        <div
          className={cn(
            "h-full rounded-full",
            rate >= 0.85 ? "bg-success" : rate >= 0.4 ? "bg-primary" : "bg-muted-foreground/50",
          )}
          style={{ width: `${width}%` }}
        />
      </div>
      <span className="w-12 text-right text-sm font-semibold tabular-nums">
        {formatPercent(rate)}
      </span>
    </div>
  );
}

function KpiCard({
  icon: Icon,
  label,
  value,
  detail,
  tone,
}: {
  icon: typeof BarChart3;
  label: string;
  value: string;
  detail: string;
  tone: "primary" | "success" | "destructive" | "warning";
}) {
  const toneClass = {
    primary: "bg-primary/10 text-primary",
    success: "bg-success-soft text-success",
    destructive: "bg-destructive/10 text-destructive",
    warning: "bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300",
  }[tone];
  return (
    <Card>
      <CardContent className="flex items-start gap-4 p-5">
        <span className={cn("flex size-10 shrink-0 items-center justify-center rounded-lg", toneClass)}>
          <Icon className="size-5" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-medium text-muted-foreground">{label}</p>
          <p className="mt-1 font-display text-3xl font-bold tabular-nums text-foreground">{value}</p>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">{detail}</p>
        </div>
      </CardContent>
    </Card>
  );
}

function MetricsRows({
  rows,
}: {
  rows: Array<{ key: string; name: string; secondary: string; inactive?: boolean } & MetricsCounts>;
}) {
  return (
    <>
      {rows.map((row) => (
        <TableRow key={row.key}>
          <TableCell className="min-w-48">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-foreground">{row.name}</span>
              {row.inactive && <Badge variant="secondary">Inactivo</Badge>}
            </div>
            <p className="text-xs text-muted-foreground">{row.secondary}</p>
          </TableCell>
          <TableCell className="text-right tabular-nums">
            {row.bookedSlots.toLocaleString("es-CL")} / {row.capacitySlots.toLocaleString("es-CL")}
          </TableCell>
          <TableCell>
            <OccupancyBar rate={row.occupancyRate} />
          </TableCell>
          <TableCell className="text-right tabular-nums">{row.attended.toLocaleString("es-CL")}</TableCell>
          <TableCell className="text-right tabular-nums">{row.cancelled.toLocaleString("es-CL")}</TableCell>
          <TableCell className="text-right tabular-nums">{row.noShows.toLocaleString("es-CL")}</TableCell>
          <TableCell className="text-right tabular-nums">{formatPercent(row.noShowRate, 1)}</TableCell>
        </TableRow>
      ))}
    </>
  );
}

function MetricsTableHead({ firstColumn }: { firstColumn: string }) {
  return (
    <TableHeader>
      <TableRow>
        <TableHead>{firstColumn}</TableHead>
        <TableHead className="text-right">Reservadas / bloques</TableHead>
        <TableHead>Ocupación</TableHead>
        <TableHead className="text-right">Atendidas</TableHead>
        <TableHead className="text-right">Canceladas</TableHead>
        <TableHead className="text-right">Inasistencias</TableHead>
        <TableHead className="text-right">% inasistencia</TableHead>
      </TableRow>
    </TableHeader>
  );
}

export function AdminMetricsPanel() {
  const today = useMemo(() => format(clinicNow(), "yyyy-MM-dd"), []);
  const [choice, setChoice] = useState<PeriodChoice>("last30");
  const [customFrom, setCustomFrom] = useState(() => resolvePeriod("last30", today).from);
  const [customTo, setCustomTo] = useState(today);

  const { from, to } = choice === "custom" ? { from: customFrom, to: customTo } : resolvePeriod(choice, today);
  const rangeIsValid = isValidRange(from, to);

  const metricsQuery = useQuery({
    queryKey: ["admin-metrics", from, to],
    queryFn: () => fetchAdminMetrics(from, to),
    enabled: rangeIsValid,
    staleTime: 60_000,
    // Sin reintentos: un error de permisos o de migración debe verse al instante.
    retry: false,
  });

  const metrics = metricsQuery.data;
  const summary = metrics?.summary;
  const isEmpty = metrics !== undefined && metrics.summary.capacitySlots === 0 && metrics.summary.totalAppointments === 0;

  const chartData = (metrics?.bySpecialty ?? []).map((row) => ({
    specialty: row.specialty,
    attended: row.attended,
    cancelled: row.cancelled,
    noShows: row.noShows,
  }));

  return (
    <>
      <PageHeading
        eyebrow="Panel de Administración"
        title="Ocupación y asistencia"
        description="Revisa qué tan llena está la agenda de cada profesional y especialidad, y cuántas citas se atienden, se cancelan o quedan sin asistir."
      />

      <div className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
        <Card>
          <CardContent className="flex flex-col gap-4 p-5 sm:flex-row sm:items-end">
            <div className="space-y-1.5 sm:w-60">
              <Label htmlFor="metrics-period" className="text-sm font-semibold">
                Período
              </Label>
              <Select value={choice} onValueChange={(value) => setChoice(value as PeriodChoice)}>
                <SelectTrigger id="metrics-period">
                  <SelectValue placeholder="Selecciona un período" />
                </SelectTrigger>
                <SelectContent position="popper">
                  {PERIOD_PRESETS.map((preset) => (
                    <SelectItem key={preset.value} value={preset.value}>
                      {preset.label}
                    </SelectItem>
                  ))}
                  <SelectItem value="custom">Personalizado</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {choice === "custom" && (
              <div className="grid grid-cols-2 gap-4 sm:flex">
                <div className="space-y-1.5">
                  <Label htmlFor="metrics-from" className="text-sm font-semibold">
                    Desde
                  </Label>
                  <Input
                    id="metrics-from"
                    type="date"
                    value={customFrom}
                    max={customTo || undefined}
                    onChange={(e) => setCustomFrom(e.target.value)}
                    aria-invalid={!rangeIsValid}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="metrics-to" className="text-sm font-semibold">
                    Hasta
                  </Label>
                  <Input
                    id="metrics-to"
                    type="date"
                    value={customTo}
                    min={customFrom || undefined}
                    onChange={(e) => setCustomTo(e.target.value)}
                    aria-invalid={!rangeIsValid}
                  />
                </div>
              </div>
            )}

            <p className="text-sm text-muted-foreground sm:ml-auto">
              {rangeIsValid
                ? `Del ${from.split("-").reverse().join("-")} al ${to.split("-").reverse().join("-")}`
                : "Elige un rango válido de hasta 366 días."}
            </p>
          </CardContent>
        </Card>

        {metricsQuery.isError && (
          <Card className="border-destructive/40">
            <CardContent className="flex items-start gap-3 p-5 text-sm text-destructive" role="alert">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{translateMetricsError(metricsQuery.error)}</span>
            </CardContent>
          </Card>
        )}

        {metricsQuery.isLoading && rangeIsValid && (
          <div className="space-y-6" aria-busy="true" aria-live="polite">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {Array.from({ length: 4 }, (_, i) => (
                <Skeleton key={i} className="h-32 rounded-xl" />
              ))}
            </div>
            <Skeleton className="h-72 rounded-xl" />
          </div>
        )}

        {metrics && summary && (
          <>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <KpiCard
                icon={BarChart3}
                tone="primary"
                label="Tasa de ocupación"
                value={formatPercent(summary.occupancyRate)}
                detail={`${summary.bookedSlots.toLocaleString("es-CL")} de ${summary.capacitySlots.toLocaleString("es-CL")} bloques de agenda reservados`}
              />
              <KpiCard
                icon={CalendarCheck2}
                tone="success"
                label="Citas atendidas"
                value={summary.attended.toLocaleString("es-CL")}
                detail={`${summary.upcoming.toLocaleString("es-CL")} citas próximas por atender`}
              />
              <KpiCard
                icon={CalendarX2}
                tone="destructive"
                label="Citas canceladas"
                value={summary.cancelled.toLocaleString("es-CL")}
                detail={`${formatPercent(summary.cancellationRate, 1)} del total de citas del período`}
              />
              <KpiCard
                icon={UserX}
                tone="warning"
                label="Inasistencias"
                value={summary.noShows.toLocaleString("es-CL")}
                detail={`${formatPercent(summary.noShowRate, 1)} de las citas que ya ocurrieron`}
              />
            </div>

            {isEmpty ? (
              <Card>
                <CardContent className="p-8 text-center text-sm text-muted-foreground">
                  No hay agenda ni citas registradas en este período. Prueba con otro rango de fechas.
                </CardContent>
              </Card>
            ) : (
              <>
                {chartData.length > 0 && (
                  <Card>
                    <CardContent className="p-5">
                      <h2 className="font-display text-lg font-bold text-foreground">
                        Atendidas vs. canceladas por especialidad
                      </h2>
                      <p className="mt-1 text-sm text-muted-foreground">
                        Incluye también las inasistencias para comparar el resultado de cada cita.
                      </p>
                      <ChartContainer
                        config={chartConfig}
                        className="mt-4 aspect-auto w-full"
                        style={{ height: Math.max(220, chartData.length * 64 + 56) }}
                      >
                        <BarChart data={chartData} layout="vertical" margin={{ left: 8, right: 16 }}>
                          <CartesianGrid horizontal={false} />
                          <XAxis type="number" allowDecimals={false} />
                          <YAxis
                            type="category"
                            dataKey="specialty"
                            width={120}
                            tickLine={false}
                            axisLine={false}
                          />
                          <ChartTooltip content={<ChartTooltipContent />} />
                          <ChartLegend content={<ChartLegendContent />} />
                          <Bar dataKey="attended" fill="var(--color-attended)" radius={3} />
                          <Bar dataKey="cancelled" fill="var(--color-cancelled)" radius={3} />
                          <Bar dataKey="noShows" fill="var(--color-noShows)" radius={3} />
                        </BarChart>
                      </ChartContainer>
                    </CardContent>
                  </Card>
                )}

                <Card>
                  <CardContent className="p-5">
                    <Tabs defaultValue="doctors">
                      <TabsList>
                        <TabsTrigger value="doctors">Por médico</TabsTrigger>
                        <TabsTrigger value="specialties">Por especialidad</TabsTrigger>
                      </TabsList>

                      <TabsContent value="doctors" className="mt-4 overflow-x-auto">
                        <Table>
                          <MetricsTableHead firstColumn="Profesional" />
                          <TableBody>
                            <MetricsRows
                              rows={metrics.byDoctor.map((row) => ({
                                ...row,
                                key: row.doctorId,
                                name: row.doctorName,
                                secondary: row.specialty,
                                inactive: !row.isActive,
                              }))}
                            />
                          </TableBody>
                        </Table>
                      </TabsContent>

                      <TabsContent value="specialties" className="mt-4 overflow-x-auto">
                        <Table>
                          <MetricsTableHead firstColumn="Especialidad" />
                          <TableBody>
                            <MetricsRows
                              rows={metrics.bySpecialty.map((row) => ({
                                ...row,
                                key: row.specialty,
                                name: row.specialty,
                                secondary: `${row.doctorCount} ${row.doctorCount === 1 ? "profesional" : "profesionales"}`,
                              }))}
                            />
                          </TableBody>
                        </Table>
                      </TabsContent>
                    </Tabs>
                  </CardContent>
                </Card>
              </>
            )}

            <div className="rounded-lg border border-border bg-surface-subtle p-4 text-xs leading-6 text-muted-foreground">
              <p>
                <strong className="font-semibold text-foreground">Cómo se calcula.</strong> La ocupación
                es el total de citas no canceladas dividido por los bloques que ofrece la agenda semanal
                de cada profesional en el período (descontando pausas). Una inasistencia es una cita cuyo
                horario ya terminó y que no se cerró como atendida ni como cancelada. El % de
                inasistencia se calcula sobre las citas que ya ocurrieron.
              </p>
            </div>
          </>
        )}
      </div>
    </>
  );
}
