import { describe, expect, test } from "vitest";
import {
  classifyAppointment,
  computeAdminMetrics,
  formatPercent,
  isValidRange,
  resolvePeriod,
  slotsPerDay,
  weekdayOccurrences,
  type AppointmentAggregate,
  type MetricsDoctor,
  type MetricsScheduleRule,
} from "./admin-metrics";

const rule = (overrides: Partial<MetricsScheduleRule> = {}): MetricsScheduleRule => ({
  doctor_id: "d1",
  day_of_week: 0,
  start_time: "09:00:00",
  end_time: "18:00:00",
  break_start: "13:00:00",
  break_end: "14:00:00",
  slot_duration_minutes: 30,
  is_available: true,
  ...overrides,
});

const doctors: MetricsDoctor[] = [
  { id: "d1", full_name: "Dra. Camila Rojas", specialty: "Cardiología", is_active: true },
  { id: "d2", full_name: "Dr. Pablo Soto", specialty: "Cardiología", is_active: true },
  { id: "d3", full_name: "Dra. Ana Vera", specialty: "Pediatría", is_active: true },
  { id: "d4", full_name: "Dr. Inactivo", specialty: "Pediatría", is_active: false },
];

const agg = (
  doctor_id: string,
  status: string,
  total: number,
  is_past = true,
  appointment_date = "2026-11-02",
): AppointmentAggregate => ({ doctor_id, appointment_date, status, is_past, total });

describe("slotsPerDay", () => {
  test("descuenta la pausa y respeta la duración del bloque", () => {
    // 09:00–18:00 = 18 bloques de 30 min, menos 2 de la pausa 13:00–14:00
    expect(slotsPerDay(rule())).toBe(16);
  });

  test("sin pausa cuenta todos los bloques", () => {
    expect(slotsPerDay(rule({ break_start: null, break_end: null }))).toBe(18);
  });

  test("día no disponible no aporta capacidad", () => {
    expect(slotsPerDay(rule({ is_available: false }))).toBe(0);
  });

  test("no cuenta un bloque que no cabe completo al final de la jornada", () => {
    expect(
      slotsPerDay(
        rule({ start_time: "09:00", end_time: "10:45", break_start: null, break_end: null }),
      ),
    ).toBe(3);
  });
});

describe("weekdayOccurrences", () => {
  test("noviembre de 2026 empieza en domingo y tiene 30 días", () => {
    // lun..dom
    expect(weekdayOccurrences("2026-11-01", "2026-11-30")).toEqual([5, 4, 4, 4, 4, 4, 5]);
  });

  test("rango inválido devuelve ceros", () => {
    expect(weekdayOccurrences("2026-11-30", "2026-11-01")).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });
});

describe("isValidRange", () => {
  test("acepta rangos normales y rechaza invertidos, mal formados o demasiado largos", () => {
    expect(isValidRange("2026-11-01", "2026-11-30")).toBe(true);
    expect(isValidRange("2026-11-30", "2026-11-01")).toBe(false);
    expect(isValidRange("2026-13-01", "2026-13-02")).toBe(false);
    expect(isValidRange("hoy", "2026-11-02")).toBe(false);
    expect(isValidRange("2025-01-01", "2026-11-01")).toBe(false);
  });
});

describe("classifyAppointment", () => {
  test("agrupa estados en español e inglés", () => {
    expect(classifyAppointment("cancelada", false)).toBe("cancelled");
    expect(classifyAppointment("cancelled", true)).toBe("cancelled");
    expect(classifyAppointment("completada", true)).toBe("attended");
    expect(classifyAppointment("completed", true)).toBe("attended");
  });

  test("una cita activa ya pasada es inasistencia; una futura es próxima", () => {
    expect(classifyAppointment("confirmed", true)).toBe("noShow");
    expect(classifyAppointment("confirmada", true)).toBe("noShow");
    expect(classifyAppointment("scheduled", false)).toBe("upcoming");
  });

  test("reconoce estados explícitos de inasistencia y descarta desconocidos", () => {
    expect(classifyAppointment("no_show", false)).toBe("noShow");
    expect(classifyAppointment("no_asistio", true)).toBe("noShow");
    expect(classifyAppointment("algo-raro", true)).toBe("ignored");
  });
});

describe("computeAdminMetrics", () => {
  const schedules = [
    rule({ doctor_id: "d1" }),
    rule({ doctor_id: "d2", day_of_week: 1 }),
    rule({ doctor_id: "d3", day_of_week: 2 }),
    rule({ doctor_id: "d4", day_of_week: 2 }),
  ];
  const from = "2026-11-01";
  const to = "2026-11-30";

  const metrics = computeAdminMetrics({
    doctors,
    schedules,
    from,
    to,
    aggregates: [
      agg("d1", "completed", 30),
      agg("d1", "confirmed", 10, true), // inasistencias
      agg("d1", "cancelled", 20),
      agg("d1", "confirmed", 5, false, "2026-11-25"), // próximas
      agg("d2", "completada", 8),
      agg("d3", "cancelada", 4),
      agg("d3", "completed", 12),
      agg("d1", "completed", 99, true, "2026-10-31"), // fuera del período
      agg("zzz", "completed", 99), // médico desconocido
    ],
  });

  test("calcula capacidad por médico a partir de la agenda semanal", () => {
    const d1 = metrics.byDoctor.find((d) => d.doctorId === "d1");
    const d2 = metrics.byDoctor.find((d) => d.doctorId === "d2");
    // d1 atiende lunes: 5 lunes × 16 bloques; d2 martes: 4 × 16
    expect(d1?.capacitySlots).toBe(80);
    expect(d2?.capacitySlots).toBe(64);
  });

  test("calcula atendidas, canceladas, inasistencias y tasa de ocupación", () => {
    const d1 = metrics.byDoctor.find((d) => d.doctorId === "d1");
    expect(d1).toMatchObject({
      attended: 30,
      cancelled: 20,
      noShows: 10,
      upcoming: 5,
      bookedSlots: 45,
      totalAppointments: 65,
    });
    expect(d1?.occupancyRate).toBeCloseTo(45 / 80);
    expect(d1?.cancellationRate).toBeCloseTo(20 / 65);
    expect(d1?.noShowRate).toBeCloseTo(10 / 40);
  });

  test("agrupa por especialidad sumando médicos", () => {
    const cardio = metrics.bySpecialty.find((s) => s.specialty === "Cardiología");
    expect(cardio).toMatchObject({
      doctorCount: 2,
      capacitySlots: 144,
      attended: 38,
      cancelled: 20,
      noShows: 10,
    });
    expect(cardio?.occupancyRate).toBeCloseTo(53 / 144);
  });

  test("ignora médicos inactivos sin citas y citas fuera del período", () => {
    expect(metrics.byDoctor.some((d) => d.doctorId === "d4")).toBe(false);
    const pediatria = metrics.bySpecialty.find((s) => s.specialty === "Pediatría");
    expect(pediatria?.doctorCount).toBe(1);
    expect(pediatria?.capacitySlots).toBe(64);
  });

  test("el resumen coincide con la suma de los médicos", () => {
    const sum = (key: "attended" | "cancelled" | "noShows" | "capacitySlots") =>
      metrics.byDoctor.reduce((acc, d) => acc + d[key], 0);
    expect(metrics.summary.attended).toBe(sum("attended"));
    expect(metrics.summary.cancelled).toBe(sum("cancelled"));
    expect(metrics.summary.noShows).toBe(sum("noShows"));
    expect(metrics.summary.capacitySlots).toBe(sum("capacitySlots"));
  });

  test("médico inactivo con citas en el período sí se incluye", () => {
    const result = computeAdminMetrics({
      doctors,
      schedules,
      from,
      to,
      aggregates: [agg("d4", "completed", 3)],
    });
    const inactive = result.byDoctor.find((d) => d.doctorId === "d4");
    expect(inactive?.attended).toBe(3);
    expect(inactive?.isActive).toBe(false);
    expect(inactive?.capacitySlots).toBe(64);
  });

  test("sin datos devuelve tasas nulas, no NaN", () => {
    const empty = computeAdminMetrics({ doctors: [], schedules: [], aggregates: [], from, to });
    expect(empty.summary.occupancyRate).toBeNull();
    expect(empty.summary.cancellationRate).toBeNull();
    expect(empty.summary.noShowRate).toBeNull();
    expect(empty.byDoctor).toEqual([]);
    expect(empty.bySpecialty).toEqual([]);
  });

  test("ordena médicos por ocupación descendente", () => {
    const rates = metrics.byDoctor.map((d) => d.occupancyRate ?? -1);
    expect(rates).toEqual([...rates].sort((a, b) => b - a));
  });
});

describe("resolvePeriod", () => {
  test("presets relativos a la fecha de la clínica", () => {
    expect(resolvePeriod("last30", "2026-11-28")).toEqual({ from: "2026-10-30", to: "2026-11-28" });
    expect(resolvePeriod("last90", "2026-11-28")).toEqual({ from: "2026-08-31", to: "2026-11-28" });
    expect(resolvePeriod("thisMonth", "2026-11-28")).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(resolvePeriod("lastMonth", "2026-11-28")).toEqual({
      from: "2026-10-01",
      to: "2026-10-31",
    });
  });

  test("mes anterior cruza el cambio de año", () => {
    expect(resolvePeriod("lastMonth", "2027-01-15")).toEqual({
      from: "2026-12-01",
      to: "2026-12-31",
    });
  });
});

describe("formatPercent", () => {
  test("formatea y tolera null", () => {
    expect(formatPercent(0.5)).toBe("50%");
    expect(formatPercent(null)).toBe("—");
    expect(formatPercent(0.1234, 1)).toBe("12,3%");
  });
});
