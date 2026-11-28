import { addMinutesToTime, clinicMomentIn, nextWeekMonday } from "../support/dates";
import { CARDS, expect, fillCard, loginAsPatient, test } from "../support/fixtures";
import { OTHER_PATIENT_ID, TEST_DOCTOR, TEST_PATIENT_ID } from "../support/supabase-mock";

/**
 * Req. #19 — Flujo crítico: agendamiento y cancelación de una cita.
 * Cubre además la política de aviso mínimo (Req. #6) y la protección anti doble reserva (Req. #5).
 */

const SLOT = "11:00"; // bloque libre del lunes de la próxima semana (el 10:00 está tomado por otro paciente)

/** Abre el diálogo de reserva y lo deja en la semana siguiente, donde siempre hay bloques futuros. */
async function openBookingNextWeek(page: import("@playwright/test").Page) {
  await page.goto("/medicos");
  await page.getByRole("button", { name: "Agendar cita" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: TEST_DOCTOR.full_name })).toBeVisible();
  await dialog.getByRole("button", { name: "Avanzar 7 días" }).click();
  await expect(dialog.getByRole("button", { name: "09:00", exact: true })).toBeEnabled();
  return dialog;
}

test.describe("Agendamiento y cancelación de citas", () => {
  test("el paciente agenda una cita, la ve en Mi agenda y la cancela", async ({ page, mock }) => {
    // 1. Inicio de sesión
    await loginAsPatient(page);

    // 2. Reserva: elegir bloque libre y pagar con tarjeta aprobada
    const dialog = await openBookingNextWeek(page);
    await expect(dialog.getByRole("button", { name: "10:00", exact: true })).toBeDisabled(); // ocupado
    await dialog.getByRole("button", { name: SLOT, exact: true }).click();
    await dialog.getByRole("button", { name: `Continuar al pago - ${SLOT}` }).click();

    await fillCard(page, CARDS.approved);
    await dialog.getByRole("button", { name: /^Pagar/ }).click();
    await expect(dialog.getByText("¡Pago aprobado y cita confirmada!")).toBeVisible({
      timeout: 15_000,
    });

    // La cita quedó persistida como confirmada para este paciente
    const created = mock.myAppointments();
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      doctor_id: TEST_DOCTOR.id,
      appointment_date: nextWeekMonday(),
      start_time: SLOT,
      status: "confirmed",
    });

    // 3. Mi agenda muestra la cita como confirmada
    await dialog.getByRole("link", { name: "Ver mi agenda" }).click();
    await expect(page).toHaveURL(/\/mi-agenda/);
    const card = page.locator("article").filter({ hasText: TEST_DOCTOR.full_name });
    await expect(card).toBeVisible();
    await expect(card.getByText("Confirmada")).toBeVisible();
    await expect(card).toContainText(/11:00\s*–\s*11:30/);

    // 4. Cancelación con confirmación
    await card.getByRole("button", { name: "Cancelar Cita" }).click();
    const confirm = page.getByRole("alertdialog");
    await expect(confirm.getByRole("heading", { name: "Cancelar cita" })).toBeVisible();
    await confirm.getByRole("button", { name: "Sí, cancelar cita" }).click();
    await expect(page.getByText("Cita cancelada correctamente")).toBeVisible();

    // La cita pasa de "Próximas" a "Historial y canceladas" y la BD queda cancelada
    await expect(page.getByText("Aún no tienes citas agendadas")).toBeVisible();
    await page.getByRole("tab", { name: /Historial y canceladas/ }).click();
    const cancelled = page.locator("article").filter({ hasText: TEST_DOCTOR.full_name });
    await expect(cancelled.getByText("Cancelada")).toBeVisible();
    expect(mock.myAppointments()[0]).toMatchObject({ status: "cancelled" });
  });

  test("el horario cancelado vuelve a estar disponible para otros pacientes", async ({
    page,
    mock,
  }) => {
    const date = nextWeekMonday();
    mock.addAppointment({ appointment_date: date, start_time: `${SLOT}:00`, end_time: "11:30:00" });

    await loginAsPatient(page);
    let dialog = await openBookingNextWeek(page);
    await expect(dialog.getByRole("button", { name: SLOT, exact: true })).toBeDisabled();
    await page.keyboard.press("Escape");

    // Cancelar desde Mi agenda
    await page.goto("/mi-agenda");
    const card = page.locator("article").filter({ hasText: TEST_DOCTOR.full_name });
    await card.getByRole("button", { name: "Cancelar Cita" }).click();
    await page.getByRole("button", { name: "Sí, cancelar cita" }).click();
    await expect(page.getByText("Cita cancelada correctamente")).toBeVisible();

    dialog = await openBookingNextWeek(page);
    await expect(dialog.getByRole("button", { name: SLOT, exact: true })).toBeEnabled();
  });

  test("si otro paciente toma el bloque antes de confirmar, la reserva se rechaza", async ({
    page,
    mock,
  }) => {
    await loginAsPatient(page);
    const dialog = await openBookingNextWeek(page);
    await dialog.getByRole("button", { name: SLOT, exact: true }).click();

    // Otro paciente reserva el mismo bloque justo antes de que éste continúe
    mock.addAppointment({
      patient_id: OTHER_PATIENT_ID,
      appointment_date: nextWeekMonday(),
      start_time: `${SLOT}:00`,
      end_time: "11:30:00",
    });
    await dialog.getByRole("button", { name: `Continuar al pago - ${SLOT}` }).click();

    await expect(page.getByText(/acaba de ser reservado por otro paciente/)).toBeVisible();
    expect(mock.myAppointments()).toHaveLength(0);
    await expect(dialog.getByRole("button", { name: SLOT, exact: true })).toBeDisabled();
  });

  test("un pago rechazado no reserva la hora ni genera cita", async ({ page, mock }) => {
    await loginAsPatient(page);
    const dialog = await openBookingNextWeek(page);
    await dialog.getByRole("button", { name: SLOT, exact: true }).click();
    await dialog.getByRole("button", { name: `Continuar al pago - ${SLOT}` }).click();

    await fillCard(page, CARDS.rejected);
    await dialog.getByRole("button", { name: /^Pagar/ }).click();

    await expect(dialog.getByText("Pago rechazado.")).toBeVisible({ timeout: 15_000 });
    expect(mock.myAppointments()).toHaveLength(0);
  });

  test("no se puede cancelar una cita con menos de 2 horas de anticipación", async ({
    page,
    mock,
  }) => {
    const soon = clinicMomentIn(60);
    mock.addAppointment({
      appointment_date: soon.date,
      start_time: `${soon.time}:00`,
      end_time: `${addMinutesToTime(soon.time, 30)}:00`,
    });

    await loginAsPatient(page);
    await page.goto("/mi-agenda");
    const card = page.locator("article").filter({ hasText: TEST_DOCTOR.full_name });
    await expect(card.getByRole("button", { name: "Cancelar Cita" })).toBeDisabled();
    await expect(card.getByRole("note")).toContainText("menos de 2 horas de anticipación");
    expect(mock.myAppointments()[0]).toMatchObject({
      status: "confirmed",
      patient_id: TEST_PATIENT_ID,
    });
  });

  test("Mi agenda exige sesión: un visitante es redirigido al acceso", async ({ page }) => {
    await page.goto("/mi-agenda");
    await expect(page).toHaveURL(/\/acceso/, { timeout: 20_000 });
    await expect(page.getByRole("button", { name: "Iniciar sesión" })).toBeVisible();
  });

  test("credenciales inválidas muestran un error y no inician sesión", async ({ page }) => {
    await page.goto("/acceso");
    const submitButton = page.getByRole("button", { name: "Iniciar sesión" });
    await expect(submitButton).toBeEnabled({ timeout: 30_000 });
    await page.getByLabel("Correo electrónico").fill("nadie@medicita.test");
    await page.getByLabel("Contraseña").fill("incorrecta1");
    await submitButton.click();
    await expect(page.getByText("Invalid login credentials")).toBeVisible();
    await expect(page).toHaveURL(/\/acceso/);
  });
});
