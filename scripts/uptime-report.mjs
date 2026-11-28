#!/usr/bin/env node
/**
 * Reporte formal de disponibilidad (Req. #12 — SLA >= 99 % en horario 06:00–22:00, hora de Chile).
 *
 * Entrada : incidentes (caídas) exportados desde UptimeRobot / BetterStack, en CSV o JSON.
 * Salida  : reporte en Markdown con disponibilidad global, por día, incidentes y veredicto.
 *
 * Uso:
 *   node scripts/uptime-report.mjs --incidents caidas.csv --from 2026-11-01 --to 2026-11-30 \
 *        [--sla 99] [--tz America/Santiago] [--window 06:00-22:00] [--service "medicita-hub.pages.dev"] \
 *        [--out docs/devops/reportes/2026-11.md]
 *
 * Formato de incidentes (CSV con cabecera, o JSON [{start,end}]):
 *   start,end                      -> instantes ISO-8601 (ej. 2026-11-05T14:02:00Z o con offset)
 *   start,duration_seconds         -> alternativa si el proveedor entrega duración
 * Una caída aún abierta puede dejar `end` vacío (se cierra en el límite del periodo).
 *
 * Disponibilidad = 1 - (minutos caídos DENTRO de la ventana diaria / minutos totales de la ventana).
 * Las caídas fuera de 06:00–22:00 no cuentan, tal como define el requerimiento.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const MIN = 60_000;

// ---------------------------------------------------------------------------------------------
// Zona horaria sin dependencias (soporta horario de verano de Chile)
// ---------------------------------------------------------------------------------------------

/** Diferencia (ms) entre la hora local de `tz` y UTC en el instante `utcMs`. */
export function tzOffsetMs(utcMs, tz) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(new Date(utcMs))
      .map((x) => [x.type, x.value]),
  );
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** Instante UTC (ms) correspondiente a una hora de pared en `tz`. */
export function zonedToUtcMs(year, month, day, hour, minute, tz) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let utc = guess - tzOffsetMs(guess, tz);
  utc = guess - tzOffsetMs(utc, tz); // segunda pasada: corrige cruces de cambio de hora
  return utc;
}

const parseDay = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) throw new Error(`Fecha inválida "${s}" (usa YYYY-MM-DD)`);
  return { y: +m[1], mo: +m[2], d: +m[3] };
};

const parseHM = (s) => {
  const m = /^(\d{2}):(\d{2})$/.exec(s);
  if (!m) throw new Error(`Hora inválida "${s}" (usa HH:MM)`);
  return { h: +m[1], mi: +m[2] };
};

// ---------------------------------------------------------------------------------------------
// Parseo de incidentes
// ---------------------------------------------------------------------------------------------

function splitCsvLine(line) {
  const out = [];
  let cur = "";
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (ch === "," && !quoted) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

/** Convierte texto CSV o JSON en [{ startMs, endMs|null }]. */
export function parseIncidents(text) {
  const trimmed = text.trim();
  let rows;
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    const data = JSON.parse(trimmed);
    rows = Array.isArray(data) ? data : (data.incidents ?? []);
  } else {
    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim());
    const header = splitCsvLine(lines[0] ?? "").map((h) => h.toLowerCase());
    rows = lines
      .slice(1)
      .map((line) => Object.fromEntries(splitCsvLine(line).map((v, i) => [header[i], v])));
  }
  return rows.map((r, i) => {
    const start = Date.parse(r.start);
    if (Number.isNaN(start)) throw new Error(`Incidente #${i + 1}: "start" inválido (${r.start})`);
    let end = null;
    if (r.end) {
      end = Date.parse(r.end);
      if (Number.isNaN(end)) throw new Error(`Incidente #${i + 1}: "end" inválido (${r.end})`);
    } else if (r.duration_seconds !== undefined && r.duration_seconds !== "") {
      end = start + Number(r.duration_seconds) * 1000;
    }
    if (end !== null && end < start)
      throw new Error(`Incidente #${i + 1}: "end" anterior a "start"`);
    return { startMs: start, endMs: end };
  });
}

// ---------------------------------------------------------------------------------------------
// Cálculo
// ---------------------------------------------------------------------------------------------

/** Une intervalos solapados para no contar dos veces la misma caída. */
function mergeIntervals(intervals) {
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [s, e] of sorted) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  return merged;
}

const overlapMs = (aS, aE, bS, bE) => Math.max(0, Math.min(aE, bE) - Math.max(aS, bS));

/**
 * @param {{startMs:number,endMs:number|null}[]} incidents
 * @param {{from:string,to:string,tz?:string,window?:string,slaPercent?:number,nowMs?:number}} opts
 */
export function computeAvailability(incidents, opts) {
  const tz = opts.tz ?? "America/Santiago";
  const [ws, we] = (opts.window ?? "06:00-22:00").split("-");
  const wStart = parseHM(ws);
  const wEnd = parseHM(we);
  const sla = opts.slaPercent ?? 99;
  const nowMs = opts.nowMs ?? Date.now();
  const first = parseDay(opts.from);
  const last = parseDay(opts.to);

  const periodEnd = zonedToUtcMs(last.y, last.mo, last.d, wEnd.h, wEnd.mi, tz);
  // Solo las caídas aún abiertas (sin fin) se cierran en el límite del periodo.
  const closed = incidents.map((i) => [i.startMs, i.endMs ?? Math.max(periodEnd, i.startMs)]);
  const downtime = mergeIntervals(closed.filter(([s, e]) => e > s));

  const days = [];
  const cursor = new Date(Date.UTC(first.y, first.mo - 1, first.d));
  const endDay = Date.UTC(last.y, last.mo - 1, last.d);
  for (; cursor.getTime() <= endDay; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    const y = cursor.getUTCFullYear();
    const mo = cursor.getUTCMonth() + 1;
    const d = cursor.getUTCDate();
    const dayStart = zonedToUtcMs(y, mo, d, wStart.h, wStart.mi, tz);
    const dayEnd = zonedToUtcMs(y, mo, d, wEnd.h, wEnd.mi, tz);
    // Solo se mide el tramo de la ventana que ya ocurrió (no se premia ni castiga el futuro).
    const measuredEnd = Math.min(dayEnd, nowMs);
    if (measuredEnd <= dayStart) continue;
    const windowMs = measuredEnd - dayStart;
    const downMs = downtime.reduce(
      (acc, [s, e]) => acc + overlapMs(s, e, dayStart, measuredEnd),
      0,
    );
    days.push({
      date: `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`,
      windowMin: windowMs / MIN,
      downMin: downMs / MIN,
      availability: 100 * (1 - downMs / windowMs),
    });
  }

  const windowMin = days.reduce((a, x) => a + x.windowMin, 0);
  const downMin = days.reduce((a, x) => a + x.downMin, 0);
  const availability = windowMin === 0 ? NaN : 100 * (1 - downMin / windowMin);

  // Incidentes con su parte que cae dentro de la ventana (para el detalle del reporte)
  const detail = downtime
    .map(([s, e]) => {
      let inWindow = 0;
      for (const day of days) {
        const [y, mo, d] = day.date.split("-").map(Number);
        inWindow += overlapMs(
          s,
          e,
          zonedToUtcMs(y, mo, d, wStart.h, wStart.mi, tz),
          Math.min(zonedToUtcMs(y, mo, d, wEnd.h, wEnd.mi, tz), nowMs),
        );
      }
      return { startMs: s, endMs: e, totalMin: (e - s) / MIN, inWindowMin: inWindow / MIN };
    })
    .filter((x) => x.inWindowMin > 0);

  const allowedDownMin = windowMin * (1 - sla / 100);
  return {
    tz,
    window: `${ws}-${we}`,
    slaPercent: sla,
    from: opts.from,
    to: opts.to,
    days,
    windowMin,
    downMin,
    availability,
    allowedDownMin,
    meetsSla: Number.isFinite(availability) && availability >= sla,
    incidents: detail,
  };
}

// ---------------------------------------------------------------------------------------------
// Reporte Markdown
// ---------------------------------------------------------------------------------------------

const fmtDate = (ms, tz) =>
  new Intl.DateTimeFormat("es-CL", {
    timeZone: tz,
    dateStyle: "short",
    timeStyle: "short",
    hourCycle: "h23",
  }).format(new Date(ms));
const pct = (n) => (Number.isFinite(n) ? `${n.toFixed(3)} %` : "s/d");
const mins = (n) => `${n.toFixed(1)} min`;

export function renderReport(result, meta = {}) {
  const verdict = result.meetsSla ? "CUMPLE" : "NO CUMPLE";
  const lines = [];
  lines.push(`# Reporte de disponibilidad — ${meta.service ?? "MediCita"}`);
  lines.push("");
  lines.push(
    `**Requerimiento:** #12 (No funcional, Must) — Disponibilidad ≥ ${result.slaPercent} % durante ${result.window} h.`,
  );
  lines.push(`**Periodo:** ${result.from} a ${result.to} (hora ${result.tz})`);
  lines.push(`**Servicio monitoreado:** ${meta.service ?? "—"}`);
  lines.push(
    `**Herramienta de monitoreo:** ${meta.tool ?? "UptimeRobot / BetterStack (sonda externa cada ≤ 5 min)"}`,
  );
  lines.push(`**Generado:** ${new Date(meta.generatedAt ?? Date.now()).toISOString()}`);
  lines.push("");
  lines.push("## Resultado");
  lines.push("");
  lines.push("| Indicador | Valor |");
  lines.push("| :-- | --: |");
  lines.push(`| Disponibilidad en horario de servicio | **${pct(result.availability)}** |`);
  lines.push(`| Objetivo (SLA) | ${result.slaPercent} % |`);
  lines.push(`| Minutos medidos (ventana ${result.window}) | ${mins(result.windowMin)} |`);
  lines.push(`| Minutos de caída dentro de la ventana | ${mins(result.downMin)} |`);
  lines.push(`| Caída máxima tolerada para cumplir | ${mins(result.allowedDownMin)} |`);
  lines.push(`| Veredicto | **${verdict}** |`);
  lines.push("");
  lines.push("## Incidentes dentro del horario de servicio");
  lines.push("");
  if (result.incidents.length === 0) {
    lines.push("Sin incidentes registrados dentro de la ventana de servicio.");
  } else {
    lines.push("| Inicio | Fin | Duración total | Dentro de 06–22 h |");
    lines.push("| :-- | :-- | --: | --: |");
    for (const i of result.incidents) {
      lines.push(
        `| ${fmtDate(i.startMs, result.tz)} | ${fmtDate(i.endMs, result.tz)} | ${mins(i.totalMin)} | ${mins(i.inWindowMin)} |`,
      );
    }
  }
  lines.push("");
  lines.push("## Detalle diario");
  lines.push("");
  lines.push("| Fecha | Minutos medidos | Minutos caído | Disponibilidad |");
  lines.push("| :-- | --: | --: | --: |");
  for (const d of result.days)
    lines.push(
      `| ${d.date} | ${mins(d.windowMin)} | ${mins(d.downMin)} | ${pct(d.availability)} |`,
    );
  lines.push("");
  lines.push("## Metodología");
  lines.push("");
  lines.push(
    `Disponibilidad = 1 − (minutos de caída dentro de ${result.window} h ÷ minutos totales de esa ventana). ` +
      "Las caídas fuera de la ventana no se consideran, y las que se solapan se cuentan una sola vez. " +
      "Los datos provienen de la sonda externa (no del propio servidor), por lo que reflejan lo que ve un paciente.",
  );
  lines.push("");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------------------------

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith("--"))
      args[a.slice(2)] =
        argv[i + 1]?.startsWith("--") || argv[i + 1] === undefined ? "true" : argv[++i];
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.incidents || !args.from || !args.to) {
    console.error(
      'Uso: node scripts/uptime-report.mjs --incidents <archivo.csv|json> --from YYYY-MM-DD --to YYYY-MM-DD [--sla 99] [--tz America/Santiago] [--window 06:00-22:00] [--service "..."] [--out reporte.md]',
    );
    process.exit(2);
  }
  const incidents = parseIncidents(readFileSync(args.incidents, "utf8"));
  const result = computeAvailability(incidents, {
    from: args.from,
    to: args.to,
    ...(args.tz ? { tz: args.tz } : {}),
    ...(args.window ? { window: args.window } : {}),
    ...(args.sla ? { slaPercent: Number(args.sla) } : {}),
  });
  const md = renderReport(result, {
    service: args.service ?? "https://medicita-hub.pages.dev",
    tool: args.tool,
  });
  if (args.out) writeFileSync(args.out, md);
  else process.stdout.write(md);
  console.error(
    `Disponibilidad ${pct(result.availability)} — ${result.meetsSla ? "CUMPLE" : "NO CUMPLE"} (SLA ${result.slaPercent} %)`,
  );
  process.exit(result.meetsSla ? 0 : 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
