# Req. #19 — Pruebas E2E con Playwright

La documentación completa (escenarios, ejecución local, funcionamiento del mock de Supabase y mantenimiento) está junto al código:
**[`e2e/README.md`](../../e2e/README.md)**.

Resumen: 7 escenarios sobre Chromium que recorren el flujo crítico *iniciar sesión → agendar → pagar → ver en Mi agenda → cancelar*,
más casos de borde (doble reserva, pago rechazado, aviso mínimo de 2 h, ruta protegida). Se ejecutan en el job `e2e` de
`.github/workflows/ci.yml` y publican el reporte HTML como artefacto.
