import { defineConfig, devices } from "@playwright/test";

/**
 * Pruebas E2E de MediCita (Req. #19).
 *
 * - Levanta la app con `npm run dev` (raíz del repo) en el puerto 4173.
 * - Supabase se SIMULA en el navegador (ver support/supabase-mock.ts), por lo que la suite es
 *   determinista y no necesita credenciales ni toca la base de datos real.
 * - Para apuntar a un despliegue ya publicado: E2E_BASE_URL=https://... npx playwright test
 *   (en ese caso no se levanta servidor local; el mock sigue interceptando Supabase solo si el
 *   despliegue fue compilado contra un host *.supabase.co).
 */
const PORT = Number(process.env["E2E_PORT"] ?? 4173);
const externalBaseUrl = process.env["E2E_BASE_URL"];
const baseURL = externalBaseUrl ?? `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: "./tests",
  outputDir: "./test-results",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  forbidOnly: !!process.env["CI"],
  retries: process.env["CI"] ? 2 : 0,
  workers: process.env["CI"] ? 2 : undefined,
  reporter: process.env["CI"]
    ? [["github"], ["html", { open: "never", outputFolder: "playwright-report" }]]
    : [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: {
    baseURL,
    locale: "es-CL",
    timezoneId: "America/Santiago", // la app calcula "ahora" en hora de Chile
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  ...(externalBaseUrl
    ? {}
    : {
        webServer: {
          command:
            process.env["E2E_SERVER_CMD"] ??
            `npm run dev -- --port ${PORT} --host 127.0.0.1 --strictPort`,
          cwd: "..",
          url: baseURL,
          reuseExistingServer: !process.env["CI"],
          timeout: 180_000,
          stdout: "pipe",
          env: {
            // Valores ficticios: todo el tráfico a *.supabase.co es interceptado por el mock.
            VITE_SUPABASE_URL: "https://e2e-mock.supabase.co",
            VITE_SUPABASE_ANON_KEY: "e2e-anon-key",
            VITE_SUPABASE_PUBLISHABLE_KEY: "e2e-anon-key",
            SUPABASE_URL: "https://e2e-mock.supabase.co",
            SUPABASE_PUBLISHABLE_KEY: "e2e-anon-key",
          },
        },
      }),
});
