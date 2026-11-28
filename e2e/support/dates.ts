/** Utilidades de fecha en hora de Chile (America/Santiago), igual que `clinicNow()` de la app. */

const TZ = "America/Santiago";

export interface ClinicMoment {
  date: string; // yyyy-MM-dd
  time: string; // HH:mm
}

export function clinicMoment(base: Date = new Date()): ClinicMoment {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: TZ,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(base)
      .map((p) => [p.type, p.value]),
  ) as Record<string, string>;
  return {
    date: `${parts["year"]}-${parts["month"]}-${parts["day"]}`,
    time: `${parts["hour"]}:${parts["minute"]}`,
  };
}

/** Suma días a una fecha yyyy-MM-dd (aritmética en UTC: sin efectos de horario de verano). */
export function addDays(date: string, days: number): string {
  const [y = 0, m = 1, d = 1] = date.split("-").map(Number);
  const result = new Date(Date.UTC(y, m - 1, d + days));
  return result.toISOString().slice(0, 10);
}

/** Lunes de la semana de la fecha dada (la semana de la app empieza en lunes). */
export function mondayOf(date: string): string {
  const [y = 0, m = 1, d = 1] = date.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = domingo
  return addDays(date, -((dow + 6) % 7));
}

/** Lunes de la semana siguiente: la primera semana que muestra el diálogo tras "Avanzar 7 días". */
export function nextWeekMonday(base: Date = new Date()): string {
  return addDays(mondayOf(clinicMoment(base).date), 7);
}

/** Momento (fecha + hora) situado `minutes` minutos después de ahora, en hora de Chile. */
export function clinicMomentIn(minutes: number, base: Date = new Date()): ClinicMoment {
  return clinicMoment(new Date(base.getTime() + minutes * 60_000));
}

/** Suma minutos a una hora HH:mm (sin pasar de medianoche; suficiente para bloques de 30 min). */
export function addMinutesToTime(time: string, minutes: number): string {
  const [h = 0, m = 0] = time.split(":").map(Number);
  const total = h * 60 + m + minutes;
  return `${String(Math.floor(total / 60) % 24).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}
