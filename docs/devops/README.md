# DevOps, Infraestructura & QA — MediCita

Responsable: área de DevOps / QA. Enfoque: confiabilidad, automatización y cobertura de pruebas.

| Req. | Prioridad | Qué se entrega | Dónde | Falta para quedar operativo |
| :-: | :-: | :-- | :-- | :-- |
| **#18** | Could · S6 | Pipeline CI/CD con Vitest, lint, tipos, build, SonarCloud y E2E | `.github/workflows/ci.yml`, `sonar-project.properties`, [ci-cd-sonarcloud.md](./ci-cd-sonarcloud.md) | Crear proyecto en SonarCloud, completar 2 valores en `sonar-project.properties`, secret `SONAR_TOKEN` |
| **#19** | Could · S7 | Suite E2E Playwright: agendar y cancelar (+ 6 escenarios de borde) | `e2e/`, [e2e-playwright.md](./e2e-playwright.md) | Primera ejecución en CI para validar contra la app (ver "Estado de verificación") |
| **#12** | Must · S4 | Guía de monitoreo externo + generador de reporte formal de disponibilidad 06–22 h | [monitoreo-disponibilidad.md](./monitoreo-disponibilidad.md), `scripts/uptime-report.mjs` | Crear los monitores en UptimeRobot/BetterStack (requiere cuenta) y esperar un periodo de medición |
| **#13** | Should · S5 | Backups diarios cifrados + prueba de restauración automática + retención 30 días | `.github/workflows/backup-supabase.yml`, `scripts/backup/`, [backups-supabase.md](./backups-supabase.md) | Secrets `SUPABASE_DB_URL` y `BACKUP_PASSPHRASE`; repo privado |

## Checklist de activación (acciones que solo el equipo puede hacer)

1. [ ] **SonarCloud:** crear organización y proyecto → completar `sonar.organization` y `sonar.projectKey` → secret `SONAR_TOKEN`.
2. [ ] **Cobertura (opcional pero recomendado):** `bun add -d @vitest/coverage-v8@^5.1.0` y commitear `bun.lock` + `package-lock.json`.
3. [ ] **Backups:** secrets `SUPABASE_DB_URL` (Session pooler) y `BACKUP_PASSPHRASE`; guardar la frase en un gestor de contraseñas; ejecutar el workflow una vez a mano (*Actions → Backup diario Supabase → Run workflow*).
4. [ ] **Monitoreo:** crear los monitores (guía en [monitoreo-disponibilidad.md](./monitoreo-disponibilidad.md)) y agregar a los 5 integrantes como contactos de alerta.
5. [ ] **Branch protection en `main`:** exigir que pasen los jobs `Lint, tests, build y SonarCloud` y `E2E (Playwright)` antes de fusionar.
6. [ ] Cuando lint y tipos estén limpios: variable de repositorio `CI_STRICT=true` para hacerlos bloqueantes.

## Estado de verificación (transparencia)

| Entregable | Cómo se verificó | Límite |
| :-- | :-- | :-- |
| `scripts/uptime-report.mjs` | 12 pruebas `node:test` (incl. horario de verano de Chile, caídas nocturnas, solapes) — pasan | Falta alimentarlo con datos reales del monitor |
| `scripts/backup/*.sh` | Ejecutados contra un PostgreSQL 16 real con el esquema de `supabase/migrations/`: respaldo cifrado, restauración, comparación de filas, contraseña incorrecta, manifest alterado, retención | No probado contra un Supabase real (requiere sus credenciales) |
| Workflows YAML | Sintaxis validada | No ejecutados en GitHub todavía |
| Suite E2E | Compila sin errores de tipos; el mock de Supabase se probó en Chromium con peticiones equivalentes a las de supabase-js | **No se pudo levantar la app** (sin acceso a la red para instalar dependencias), así que la primera corrida real en CI puede requerir ajustar algún selector |
