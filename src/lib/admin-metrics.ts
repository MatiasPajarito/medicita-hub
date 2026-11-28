import { activeStatuses, cancelledStatuses } from "@/lib/appointments";

/**
 * MUST-10 — Métricas de gestión clínica para el panel administrativo.
 *
 * Todo el cálculo vive aquí como funciones puras (sin Supabase ni React) para poder
 * testearlo. La base de datos solo entrega conteos agregados por médico/día/estado
 * (RPC `admin_appointment_metrics`), nunca datos clínicos ni de pacientes.
 *
 * Definiciones:
 * - Capacidad: bloques ofrecidos por la agenda semanal del médico dentro del período
 *   (misma regla que `generateSlots`: respeta pausa y duración del bloque).
 * - Reservadas: citas no canceladas (atendidas + inasistencias + próximas).
 * - Atendida: cita en estado `completed`/`completada` (el médico cerró la atención).
 * - Cancelada: estado `cancelled`/`cancelada`.
 * - Inasistencia (no-show): cita cuyo horario ya terminó y que sigue activa, es decir,
 *   nunca fue cerrada como atendida ni cancelada. También cuenta `no_show`/`no_asistio`
 *   si algún día se registran esos estados.
 * - Próxima: cita activa cuyo horario aún no termina.
 */

export type MetricsDoctor = {
  id: string;
  full_name: string;
  specialty: string;
  is_active: boolean;
};

export type MetricsScheduleRule = {
  doctor_id: string;
  day_of_week: number; // 0 = lunes … 6 = domingo
  start_time: string;
  end_time: string;
  break_start: string | null;
  break_end: string | null;
  slot_duration_minutes: number;
  is_available: boolean;
};

export type AppointmentAggregate = {
  doctor_id: string;
  appointment_date: string; // YYYY-MM-DD
  status: string;
  is_past: boolean;
  total: number;
};

export type MetricsCounts = {
  capacitySlots: number;
  bookedSlots: number;
  attended: number;
  cancelled: number;
  noShows: number;
  upcoming: number;
  /** Todas las citas del período, incluidas las canceladas. */
  totalAppointments: number;
  /** Reservadas ÷ capacidad. `null` si no hay capacidad. Puede superar 1 si la agenda cambió. */
  occupancyRate: number | null;
  /** Canceladas ÷ todas las citas. `null` si no hay citas. */
  cancellationRate: number | null;
  /** Inasistencias ÷ (atendidas + inasistencias). `null` si ninguna cita ha ocurrido aún. */
  noShowRate: number | null;
};

export type DoctorMetrics = MetricsCounts & {
  doctorId: string;
  doctorName: string;
  specialty: string;
  isActive: boolean;
};

export type SpecialtyMetrics = MetricsCounts & {
  specialty: string;
  doctorCount: number;
};

export type AdminMetrics = {
  from: string;
  to: string;
  summary: MetricsCounts;
  byDoctor: DoctorMetrics[];
  bySpecialty: SpecialtyMetrics[];
};

export const MAX_RANGE_DAYS = 366;

const NO_SHOW_STATUSES = ["no_show", "no_asistio"];
const ATTENDED_STATUSES = ["completed", "completada"];

type Bucket = "attended" | "cancelled" | "noShow" | "upcoming" | "ignored";

export function classifyAppointment(status: string, isPast: boolean): Bucket {
  if (cancelledStatuses.includes(status)) return "cancelled";
  if (ATTENDED_STATUSES.includes(status)) return "attended";
  if (NO_SHOW_STATUSES.includes(status)) return "noShow";
  if (activeStatuses.includes(status)) return isPast ? "noShow" : "upcoming";
  return "ignored";
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseDay(value: string): number | null {
  const match = DATE_RE.exec(value);
  if (!match) return null;
  const [, y, m, d] = match;
  const ms = Date.UTC(Number(y), Number(m) - 1, Number(d));
  const date = new Date(ms);
  if (
    date.getUTCFullYear() !== Number(y) ||
    date.getUTCMonth() !== Number(m) - 1 ||
    date.getUTCDate() !== Number(d)
  ) {
    return null;
  }
  return ms;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function isValidRange(from: string, to: string): boolean {
  const start = parseDay(from);
  const end = parseDay(to);
  if (start === null || end === null || end < start) return false;
  return (end - start) / DAY_MS <= MAX_RANGE_DAYS;
}

const toMinutes = (time: string): number => {
  const [h = 0, m = 0] = time.slice(0, 5).split(":").map(Number);
  return h * 60 + m;
};

/** Bloques reservables de un día según su regla semanal (igual que `generateSlots`). */
export function slotsPerDay(rule: MetricsScheduleRule): number {
  if (!rule.is_available || rule.slot_duration_minutes <= 0) return 0;
  const end = toMinutes(rule.end_time);
  const hasBreak = rule.break_start !== null && rule.break_end !== null;
  const breakStart = hasBreak ? toMinutes(rule.break_start as string) : 0;
  const breakEnd = hasBreak ? toMinutes(rule.break_end as string) : 0;
  let count = 0;
  for (
    let t = toMinutes(rule.start_time);
    t + rule.slot_duration_minutes <= end;
    t += rule.slot_duration_minutes
  ) {
    const inBreak = hasBreak && t < breakEnd && t + rule.slot_duration_minutes > breakStart;
    if (!inBreak) count += 1;
  }
  return count;
}

/** Cuántas veces cae cada día de la semana (0 = lunes … 6 = domingo) en el rango. */
export function weekdayOccurrences(from: string, to: string): number[] {
  const counts = [0, 0, 0, 0, 0, 0, 0];
  const start = parseDay(from);
  const end = parseDay(to);
  if (start === null || end === null || end < start) return counts;
  for (let ms = start; ms <= end; ms += DAY_MS) {
    const mondayIndex = (new Date(ms).getUTCDay() + 6) % 7;
    counts[mondayIndex] = (counts[mondayIndex] ?? 0) + 1;
  }
  return counts;
}

function emptyCounts(): Omit<MetricsCounts, "occupancyRate" | "cancellationRate" | "noShowRate"> {
  return {
    capacitySlots: 0,
    bookedSlots: 0,
    attended: 0,
    cancelled: 0,
    noShows: 0,
    upcoming: 0,
    totalAppointments: 0,
  };
}

function withRates(
  counts: Omit<MetricsCounts, "occupancyRate" | "cancellationRate" | "noShowRate">,
): MetricsCounts {
  const happened = counts.attended + counts.noShows;
  return {
    ...counts,
    occupancyRate: counts.capacitySlots > 0 ? counts.bookedSlots / counts.capacitySlots : null,
    cancellationRate:
      counts.totalAppointments > 0 ? counts.cancelled / counts.totalAppointments : null,
    noShowRate: happened > 0 ? counts.noShows / happened : null,
  };
}

function addInto(
  target: Omit<MetricsCounts, "occupancyRate" | "cancellationRate" | "noShowRate">,
  source: Omit<MetricsCounts, "occupancyRate" | "cancellationRate" | "noShowRate">,
) {
  target.capacitySlots += source.capacitySlots;
  target.bookedSlots += source.bookedSlots;
  target.attended += source.attended;
  target.cancelled += source.cancelled;
  target.noShows += source.noShows;
  target.upcoming += source.upcoming;
  target.totalAppointments += source.totalAppointments;
}

export function computeAdminMetrics(input: {
  doctors: MetricsDoctor[];
  schedules: MetricsScheduleRule[];
  aggregates: AppointmentAggregate[];
  from: string;
  to: string;
}): AdminMetrics {
  const { doctors, schedules, aggregates, from, to } = input;
  const occurrences = weekdayOccurrences(from, to);

  const doctorById = new Map(doctors.map((d) => [d.id, d]));
  const perDoctor = new Map<string, ReturnType<typeof emptyCounts>>();
  const counts = (doctorId: string) => {
    let current = perDoctor.get(doctorId);
    if (!current) {
      current = emptyCounts();
      perDoctor.set(doctorId, current);
    }
    return current;
  };

  for (const row of aggregates) {
    if (row.appointment_date < from || row.appointment_date > to) continue;
    if (!doctorById.has(row.doctor_id)) continue;
    const total = Number(row.total) || 0;
    if (total <= 0) continue;
    const bucket = classifyAppointment(row.status, row.is_past);
    if (bucket === "ignored") continue;
    const target = counts(row.doctor_id);
    target.totalAppointments += total;
    if (bucket === "cancelled") {
      target.cancelled += total;
      continue;
    }
    target.bookedSlots += total;
    if (bucket === "attended") target.attended += total;
    else if (bucket === "noShow") target.noShows += total;
    else target.upcoming += total;
  }

  // La capacidad se cuenta solo para médicos activos o con citas en el período,
  // para que un profesional dado de baja sin actividad no distorsione la ocupación.
  for (const rule of schedules) {
    const doctor = doctorById.get(rule.doctor_id);
    if (!doctor) continue;
    if (!doctor.is_active && !perDoctor.has(doctor.id)) continue;
    const days = occurrences[rule.day_of_week] ?? 0;
    if (days === 0) continue;
    counts(doctor.id).capacitySlots += slotsPerDay(rule) * days;
  }

  const byDoctor: DoctorMetrics[] = [];
  const specialtyTotals = new Map<
    string,
    { counts: ReturnType<typeof emptyCounts>; doctorCount: number }
  >();
  const summaryCounts = emptyCounts();

  for (const [doctorId, doctorCounts] of perDoctor) {
    const doctor = doctorById.get(doctorId);
    if (!doctor) continue;
    byDoctor.push({
      doctorId,
      doctorName: doctor.full_name,
      specialty: doctor.specialty,
      isActive: doctor.is_active,
      ...withRates(doctorCounts),
    });
    let bucket = specialtyTotals.get(doctor.specialty);
    if (!bucket) {
      bucket = { counts: emptyCounts(), doctorCount: 0 };
      specialtyTotals.set(doctor.specialty, bucket);
    }
    addInto(bucket.counts, doctorCounts);
    bucket.doctorCount += 1;
    addInto(summaryCounts, doctorCounts);
  }

  byDoctor.sort(
    (a, b) =>
      (b.occupancyRate ?? -1) - (a.occupancyRate ?? -1) ||
      a.doctorName.localeCompare(b.doctorName, "es"),
  );

  const bySpecialty: SpecialtyMetrics[] = Array.from(specialtyTotals, ([specialty, value]) => ({
    specialty,
    doctorCount: value.doctorCount,
    ...withRates(value.counts),
  })).sort(
    (a, b) =>
      (b.occupancyRate ?? -1) - (a.occupancyRate ?? -1) ||
      a.specialty.localeCompare(b.specialty, "es"),
  );

  return { from, to, summary: withRates(summaryCounts), byDoctor, bySpecialty };
}

export function formatPercent(rate: number | null, fractionDigits = 0): string {
  if (rate === null || !Number.isFinite(rate)) return "—";
  return `${(rate * 100).toLocaleString("es-CL", {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  })}%`;
}

export type PeriodPreset = "last30" | "thisMonth" | "lastMonth" | "last90";

export const PERIOD_PRESETS: { value: PeriodPreset; label: string }[] = [
  { value: "last30", label: "Últimos 30 días" },
  { value: "thisMonth", label: "Este mes" },
  { value: "lastMonth", label: "Mes anterior" },
  { value: "last90", label: "Últimos 90 días" },
];

function isoDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** `today` debe ser la fecha local de la clínica (YYYY-MM-DD). */
export function resolvePeriod(preset: PeriodPreset, today: string): { from: string; to: string } {
  const base = parseDay(today) ?? Date.UTC(1970, 0, 1);
  const date = new Date(base);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  switch (preset) {
    case "thisMonth":
      return { from: isoDay(Date.UTC(year, month, 1)), to: isoDay(Date.UTC(year, month + 1, 0)) };
    case "lastMonth":
      return { from: isoDay(Date.UTC(year, month - 1, 1)), to: isoDay(Date.UTC(year, month, 0)) };
    case "last90":
      return { from: isoDay(base - 89 * DAY_MS), to: isoDay(base) };
    case "last30":
    default:
      return { from: isoDay(base - 29 * DAY_MS), to: isoDay(base) };
  }
}
