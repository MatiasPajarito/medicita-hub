# Req. #12 — Monitorización externa y reporte de disponibilidad ≥ 99 % (06:00–22:00 h)

**Objetivo:** demostrar con datos de una sonda **externa** que MediCita estuvo disponible al menos el 99 % del tiempo entre las 06:00 y las 22:00 (hora de Chile).

Presupuesto de caída: la ventana mide 16 h/día = 960 min → **máx. 9,6 min de caída por día** (≈ 288 min = 4 h 48 min en un mes de 30 días).

## 1. Qué monitorear

| # | Monitor | URL | Chequeo | Intervalo |
| :-: | :-- | :-- | :-- | :-: |
| 1 | Aplicación (CDN + render) | `https://medicita-hub.pages.dev/` | HTTP 200 **y** palabra clave `MediCita` | ≤ 5 min |
| 2 | Directorio de médicos | `https://medicita-hub.pages.dev/medicos` | HTTP 200 + palabra clave `Profesionales` | ≤ 5 min |
| 3 | Backend (Supabase API) | `https://hnrforuevdezngybkcos.supabase.co/rest/v1/doctors?select=id&limit=1` | HTTP 200, con cabecera `apikey: <VITE_SUPABASE_ANON_KEY>` | ≤ 5 min |
| 4 | Heartbeat del backup (opcional) | URL generada por la herramienta | Alerta si no llega en 25 h | — |

- El **monitor 1 es el que define el SLA** (lo que ve el paciente). El 3 ayuda a distinguir si una caída es del frontend o de la base de datos.
- El monitor 3 requiere poder enviar cabeceras personalizadas (verifica que tu plan lo permita; BetterStack lo ofrece en su plan gratuito). Usa la clave
  *publishable/anon* (ya es pública en el bundle del frontend), **nunca** la `service_role`.
- Los proyectos Supabase del plan gratuito se **pausan tras un periodo de inactividad**; una pausa cuenta como caída. Tener el monitor 3 consultando la API cada 5 min evita
  que el proyecto quede inactivo, pero confirma las condiciones vigentes de tu plan en la documentación de Supabase.

## 2. Crear los monitores

### Opción A — UptimeRobot (<https://uptimerobot.com>)
1. *+ New monitor* → tipo **Keyword** (monitores 1 y 2) o **HTTP(s)** (monitor 3).
2. *Alert when keyword* **does not exist** → `MediCita`. Intervalo: el mínimo del plan (5 min en el gratuito).
3. *Alert contacts*: añade el correo de los 5 integrantes (opcional: Telegram/Slack).
4. Crea una **Status page** pública (opcional) para mostrar el estado en la demo.

### Opción B — BetterStack Uptime (<https://betterstack.com/uptime>)
1. *Monitors → Create monitor* → *Expected status code 200* + *Keyword to find*.
2. Frecuencia: la menor del plan (3 min en el gratuito). Región de chequeo: la más cercana a Chile disponible.
3. *On-call*: configurar correo/Slack. *Heartbeats* para el monitor 4.

> Usa **una** herramienta como fuente oficial del reporte para no mezclar mediciones.
> Evita las ventanas de mantenimiento: la medición 06–22 h debe incluir todos los despliegues.

## 3. Reporte formal de disponibilidad

El script `scripts/uptime-report.mjs` convierte el historial de caídas en un reporte Markdown con: disponibilidad en horario de servicio, minutos de caída,
tolerancia restante, incidentes, detalle diario, metodología y veredicto **CUMPLE / NO CUMPLE**. Solo cuenta las caídas que ocurren dentro de 06:00–22:00 (hora de Chile,
con cambio de horario de verano) y no cuenta dos veces las caídas solapadas.

1. Exporta el historial de eventos del monitor 1 (UptimeRobot: monitor → *Logs/Events* → exportar; BetterStack: *Incidents* → exportar) y déjalo como CSV con las columnas:

   ```csv
   start,end
   2026-11-05T17:00:00Z,2026-11-05T17:12:00Z
   2026-11-12T03:00:00Z,2026-11-12T04:00:00Z
   ```

   (`start,duration_seconds` también es válido; una caída abierta puede dejar `end` vacío; JSON `[{"start":"…","end":"…"}]` también se acepta).
   Las herramientas nombran distinto las columnas: renómbralas/convierte las fechas a ISO-8601 en una hoja de cálculo.

2. Genera el reporte:

   ```bash
   node scripts/uptime-report.mjs --incidents caidas-nov.csv --from 2026-11-01 --to 2026-11-30 \
        --service https://medicita-hub.pages.dev --out docs/devops/reportes/2026-11.md
   ```

   Código de salida `0` si cumple, `1` si no (útil en automatizaciones). Opciones: `--sla 99`, `--window 06:00-22:00`, `--tz America/Santiago`.

3. Commitea el reporte en `docs/devops/reportes/` y adjunta capturas del panel de la herramienta como evidencia.

El script está cubierto por pruebas (`node --test scripts/uptime-report.test.mjs`, también en el CI).

## 4. Qué hacer ante una caída

1. Alerta llega por correo → revisar monitor 1 vs 3 (¿frontend o base de datos?).
2. Frontend: estado de Cloudflare Pages y último despliegue; *rollback* al despliegue anterior desde el panel de Pages.
3. Base de datos: estado del proyecto en Supabase (¿pausado?, ¿límites del plan?) y, si hay corrupción de datos, restaurar desde backup ([backups-supabase.md](./backups-supabase.md)).
4. Registrar el incidente (hora de inicio/fin, causa, acción) para el reporte mensual.
