# Pruebas E2E — Playwright (Req. #19)

Simulan al paciente en un navegador real (Chromium, zona horaria de Chile) sobre la app corriendo en local.

## Escenarios (`tests/agendamiento-cancelacion.spec.ts`)

| # | Escenario | Cubre |
| :-: | :-- | :-- |
| 1 | Inicia sesión → elige médico y bloque libre → paga con tarjeta aprobada → ve la cita en *Mi agenda* → la cancela → aparece en *Historial y canceladas* | **Flujo crítico** (Req. #5, #6) |
| 2 | Un horario cancelado vuelve a quedar disponible | Liberación de bloque |
| 3 | Otro paciente toma el bloque antes de confirmar → la reserva se rechaza y no se crea cita | Anti doble reserva (Req. #5) |
| 4 | Pago rechazado → no se crea cita ni cargo | Pago simulado |
| 5 | Cita a < 2 h: el botón *Cancelar Cita* está deshabilitado y se explica por qué | Política de aviso mínimo (Req. #6) |
| 6 | Visitante sin sesión es redirigido a `/acceso` | Rutas protegidas |
| 7 | Credenciales inválidas muestran error | Autenticación |

## Cómo funciona (sin credenciales ni base de datos real)

`support/supabase-mock.ts` intercepta en el navegador todo el tráfico a `*.supabase.co` (Auth + PostgREST) y responde desde memoria:
médicos, horarios, pacientes y citas, con filtros PostgREST y la **restricción anti-solape** de la BD emulada (error `23P01`).
Así la suite es determinista, rápida y no toca datos clínicos. La app se compila/sirve **sin cambios**.

## Ejecutar en local

```bash
bun install                      # o npm install, en la raíz (la app)
cd e2e
npm install
npx playwright install chromium
npx playwright test              # levanta `npm run dev` en :4173 automáticamente
npx playwright test --ui         # modo interactivo para depurar
npx playwright show-report       # reporte HTML
```

Variables útiles: `E2E_PORT`, `E2E_SERVER_CMD` (otro comando de arranque) y `E2E_BASE_URL` (probar un despliegue ya publicado).

## ¿Por qué `e2e/` tiene su propio `package.json`?

Para no tocar el `bun.lock`/`package-lock.json` de la app: el CI usa `bun install --frozen-lockfile`, que fallaría si `package.json` cambiara
sin regenerar el lockfile. Si prefieren unificarlo: `bun add -d @playwright/test@1.55.0` en la raíz, mover `e2e/playwright.config.ts` a la raíz
y quitar los pasos `working-directory: e2e` del CI.

## Mantenimiento

- Si cambia un texto de la UI (p. ej. "Cancelar Cita"), actualizar el selector en el spec; los selectores usan roles y etiquetas accesibles, no clases CSS.
- Si se agrega una tabla o RPC que el flujo consulte, añadirla en `support/supabase-mock.ts` (las tablas no simuladas responden `[]` y quedan en `mock.state.log`).
- Videoconsulta (mencionada en Req. #19 del README) queda fuera de esta suite: depende de Jitsi/WebRTC externo.
