import { expect, test as base, type Page } from "@playwright/test";
import { installSupabaseMock, TEST_USER, type SupabaseMock } from "./supabase-mock";

/**
 * `test` extendido: instala automáticamente el mock de Supabase en cada prueba
 * (antes de cualquier navegación) y lo expone como fixture `mock`.
 */
export const test = base.extend<{ mock: SupabaseMock }>({
  mock: [
    async ({ context }, use) => {
      await use(await installSupabaseMock(context));
    },
    { auto: true },
  ],
});

export { expect };

/** Inicia sesión como paciente de prueba usando la pantalla real de acceso. */
export async function loginAsPatient(page: Page): Promise<void> {
  await page.goto("/acceso");
  const submitButton = page.getByRole("button", { name: "Iniciar sesión" });
  await expect(submitButton).toBeEnabled({ timeout: 30_000 });
  await page.getByLabel("Correo electrónico").fill(TEST_USER.email);
  await page.getByLabel("Contraseña").fill(TEST_USER.password);
  await submitButton.click();
  await expect(page).not.toHaveURL(/\/acceso/);
}

/** Completa el formulario de pago simulado con la tarjeta indicada. */
export async function fillCard(page: Page, number: string): Promise<void> {
  await page.getByLabel("Nombre en la tarjeta").fill("PACIENTE E2E");
  await page.getByLabel("Número de tarjeta").fill(number);
  await page.getByLabel("Vencimiento").fill("1235");
  await page.getByLabel("CVV").fill("123");
}

export const CARDS = {
  approved: "4051 8856 0044 6623",
  rejected: "5186 0595 5959 0568",
} as const;
