import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeAvailability,
  parseIncidents,
  renderReport,
  tzOffsetMs,
  zonedToUtcMs,
} from "./uptime-report.mjs";

const TZ = "America/Santiago";
// "ahora" fijo, posterior al periodo, para que las ventanas estén completas
const NOW = Date.parse("2026-12-31T00:00:00Z");

test("offset de Santiago respeta el horario de verano (UTC-3 en nov, UTC-4 en jul)", () => {
  assert.equal(tzOffsetMs(Date.parse("2026-11-27T12:00:00Z"), TZ), -3 * 3600_000);
  assert.equal(tzOffsetMs(Date.parse("2026-07-01T12:00:00Z"), TZ), -4 * 3600_000);
});

test("zonedToUtcMs convierte 06:00 locales al instante UTC correcto", () => {
  assert.equal(
    new Date(zonedToUtcMs(2026, 11, 27, 6, 0, TZ)).toISOString(),
    "2026-11-27T09:00:00.000Z",
  );
  assert.equal(
    new Date(zonedToUtcMs(2026, 7, 1, 6, 0, TZ)).toISOString(),
    "2026-07-01T10:00:00.000Z",
  );
});

test("sin incidentes: 100 % y cumple; 16 h por día de ventana", () => {
  const r = computeAvailability([], { from: "2026-11-02", to: "2026-11-08", nowMs: NOW });
  assert.equal(r.availability, 100);
  assert.equal(r.windowMin, 7 * 16 * 60);
  assert.equal(r.meetsSla, true);
});

test("una caída de 30 min dentro de la ventana se descuenta", () => {
  // 14:00–14:30 hora de Chile (UTC-3) = 17:00–17:30Z
  const inc = parseIncidents("start,end\n2026-11-05T17:00:00Z,2026-11-05T17:30:00Z");
  const r = computeAvailability(inc, { from: "2026-11-01", to: "2026-11-30", nowMs: NOW });
  assert.equal(r.downMin, 30);
  assert.equal(r.windowMin, 30 * 16 * 60);
  assert.ok(Math.abs(r.availability - 100 * (1 - 30 / (30 * 960))) < 1e-9);
  assert.equal(r.meetsSla, true);
});

test("una caída nocturna (fuera de 06–22 h) NO cuenta", () => {
  // 02:00–04:00 hora de Chile = 05:00–07:00Z
  const inc = parseIncidents("start,end\n2026-11-05T05:00:00Z,2026-11-05T07:00:00Z");
  const r = computeAvailability(inc, { from: "2026-11-05", to: "2026-11-05", nowMs: NOW });
  assert.equal(r.downMin, 0);
  assert.equal(r.incidents.length, 0);
  assert.equal(r.availability, 100);
});

test("una caída que cruza el borde de la ventana solo cuenta la parte interna", () => {
  // 21:30–23:30 hora de Chile = 00:30Z–02:30Z del día siguiente -> solo 30 min caen antes de las 22:00
  const inc = parseIncidents("start,end\n2026-11-06T00:30:00Z,2026-11-06T02:30:00Z");
  const r = computeAvailability(inc, { from: "2026-11-05", to: "2026-11-05", nowMs: NOW });
  assert.equal(r.downMin, 30);
  assert.equal(r.incidents[0].totalMin, 120);
  assert.equal(r.incidents[0].inWindowMin, 30);
});

test("incidentes solapados no se cuentan dos veces", () => {
  const inc = parseIncidents(
    "start,end\n2026-11-05T15:00:00Z,2026-11-05T15:20:00Z\n2026-11-05T15:10:00Z,2026-11-05T15:30:00Z",
  );
  const r = computeAvailability(inc, { from: "2026-11-05", to: "2026-11-05", nowMs: NOW });
  assert.equal(r.downMin, 30);
});

test("incumple el SLA cuando la caída supera el 1 % de la ventana", () => {
  // 1 día = 960 min; 1 % = 9,6 min. Caída de 15 min -> 98,44 %
  const inc = parseIncidents('[{"start":"2026-11-05T15:00:00Z","duration_seconds":900}]');
  const r = computeAvailability(inc, { from: "2026-11-05", to: "2026-11-05", nowMs: NOW });
  assert.equal(r.meetsSla, false);
  assert.ok(r.availability < 99);
  assert.ok(Math.abs(r.allowedDownMin - 9.6) < 1e-9);
});

test("caída abierta (sin fin) se cierra al final del periodo", () => {
  const inc = parseIncidents("start,end\n2026-11-05T15:00:00Z,");
  const r = computeAvailability(inc, { from: "2026-11-05", to: "2026-11-05", nowMs: NOW });
  // desde las 12:00 locales hasta las 22:00 = 600 min
  assert.equal(r.downMin, 600);
});

test("no mide el futuro: con 'ahora' a mitad del día solo se mide lo transcurrido", () => {
  const now = zonedToUtcMs(2026, 11, 5, 10, 0, TZ); // 10:00 locales
  const r = computeAvailability([], { from: "2026-11-05", to: "2026-11-06", nowMs: now });
  assert.equal(r.windowMin, 4 * 60); // 06:00–10:00 del día 5; el día 6 aún no empieza
  assert.equal(r.days.length, 1);
});

test("el reporte Markdown incluye veredicto, metodología y tablas", () => {
  const r = computeAvailability([], { from: "2026-11-02", to: "2026-11-02", nowMs: NOW });
  const md = renderReport(r, { service: "https://medicita-hub.pages.dev", generatedAt: NOW });
  assert.match(md, /Veredicto \| \*\*CUMPLE\*\*/);
  assert.match(md, /Sin incidentes registrados/);
  assert.match(md, /## Metodología/);
  assert.match(md, /\| 2026-11-02 \|/);
});

test("rechaza incidentes mal formados", () => {
  assert.throws(() => parseIncidents("start,end\nno-es-fecha,2026-11-05T15:00:00Z"), /start/);
  assert.throws(
    () => parseIncidents("start,end\n2026-11-05T16:00:00Z,2026-11-05T15:00:00Z"),
    /anterior/,
  );
});
