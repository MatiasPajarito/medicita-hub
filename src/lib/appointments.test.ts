import { describe, expect, test } from "vitest";
import {
  appointmentStatus,
  canModifyWithMinimumNotice,
  groupAppointments,
  isAppointmentOverdue,
  isEligibleForReceptionCheckIn,
  isUpcoming,
  MIN_NOTICE_MESSAGE,
  normalizeAppointmentStatus,
  normalizeDoctorAppointmentStatus,
  sortDoctorAppointmentsByTab,
  type Appointment,
} from "./appointments";

const now = new Date("2026-11-07T20:29:00");
const appointment: Appointment = {
  id: "a",
  patient_id: "p",
  doctor_id: "d",
  appointment_date: "2026-11-16",
  start_time: "09:00:00",
  end_time: "09:30:00",
  modality: "presencial",
  status: "confirmed",
  doctors: null,
};

describe("patient agenda rules", () => {
  test("confirmed future appointments belong to upcoming", () =>
    expect(isUpcoming(appointment, now)).toBe(true));
  test("scheduled future appointments belong to upcoming", () =>
    expect(isUpcoming({ ...appointment, status: "scheduled" }, now)).toBe(true));
  test("existing confirmada bookings remain visible", () =>
    expect(isUpcoming({ ...appointment, status: "confirmada" }, now)).toBe(true));
  test("same-day past hours cannot be cancelled or listed as upcoming", () =>
    expect(
      isUpcoming({ ...appointment, appointment_date: "2026-11-07", start_time: "20:00:00" }, now),
    ).toBe(false));
  test("future cancelled appointments move to history", () => {
    const groups = groupAppointments([{ ...appointment, status: "cancelled" }], now);
    expect(groups.upcoming).toHaveLength(0);
    expect(groups.history.map((a) => a.id)).toEqual(["a"]);
  });
  test("past appointments and completed appointments belong to history", () => {
    const groups = groupAppointments(
      [
        { ...appointment, id: "past", appointment_date: "2026-11-01" },
        { ...appointment, id: "completed", status: "completed" },
      ],
      now,
    );
    expect(groups.history.map((a) => a.id)).toEqual(["completed", "past"]);
  });
  test("upcoming appointments sort by date and time ascending", () => {
    expect(
      groupAppointments([{ ...appointment, id: "later", start_time: "10:00:00" }, appointment], now)
        .upcoming.map((a) => a.id),
    ).toEqual(["a", "later"]);
  });
  test("cancellation is persisted as cancelled and not treated as completed", () =>
    expect(appointmentStatus({ ...appointment, status: "cancelled" }, now).tone).toBe("cancelled"));

  test("2-hour minimum notice policy blocks cancel/reschedule when less than 2 hours remain", () => {
    const referenceNow = new Date("2026-11-10T10:00:00");
    // 1 hour 30 min ahead -> blocked
    expect(
      canModifyWithMinimumNotice(
        { appointment_date: "2026-11-10", start_time: "11:30:00", status: "confirmed" },
        referenceNow,
      ),
    ).toBe(false);
    // Exactly 2 hours ahead -> allowed
    expect(
      canModifyWithMinimumNotice(
        { appointment_date: "2026-11-10", start_time: "12:00:00", status: "confirmed" },
        referenceNow,
      ),
    ).toBe(true);
    // More than 2 hours ahead -> allowed
    expect(
      canModifyWithMinimumNotice(
        { appointment_date: "2026-11-10", start_time: "15:00:00", status: "pending" },
        referenceNow,
      ),
    ).toBe(true);
    // Cancelled appointment -> blocked even if > 2 hours ahead
    expect(
      canModifyWithMinimumNotice(
        { appointment_date: "2026-11-10", start_time: "15:00:00", status: "cancelled" },
        referenceNow,
      ),
    ).toBe(false);
    expect(MIN_NOTICE_MESSAGE).toBe(
      "No es posible cancelar o reagendar con menos de 2 horas de anticipación",
    );
  });

  test("2-hour minimum notice policy is bypassed for doctor, reception, and admin even on past appointments", () => {
    const referenceNow = new Date("2026-11-10T10:00:00");
    const pastAppointment = {
      appointment_date: "2026-11-08",
      start_time: "09:00:00",
      status: "confirmed",
    };
    const withinTwoHours = {
      appointment_date: "2026-11-10",
      start_time: "10:30:00",
      status: "confirmed",
    };

    expect(canModifyWithMinimumNotice(pastAppointment, referenceNow, "patient")).toBe(false);
    expect(canModifyWithMinimumNotice(withinTwoHours, referenceNow, "patient")).toBe(false);

    for (const staffRole of ["doctor", "recepcion", "reception", "admin"] as const) {
      expect(canModifyWithMinimumNotice(pastAppointment, referenceNow, staffRole)).toBe(true);
      expect(canModifyWithMinimumNotice(withinTwoHours, referenceNow, staffRole)).toBe(true);
    }
  });

  test("overdue pending appointments and doctor tab sorting", () => {
    const referenceNow = new Date("2026-11-10T12:00:00");
    expect(
      isAppointmentOverdue(
        {
          appointment_date: "2026-11-10",
          start_time: "11:00:00",
          end_time: "11:30:00",
          status: "confirmed",
        },
        referenceNow,
      ),
    ).toBe(true);
    expect(
      isAppointmentOverdue(
        {
          appointment_date: "2026-11-10",
          start_time: "12:00:00",
          end_time: "12:30:00",
          status: "confirmed",
        },
        referenceNow,
      ),
    ).toBe(false);
    expect(
      isAppointmentOverdue(
        {
          appointment_date: "2026-11-09",
          start_time: "10:00:00",
          end_time: "10:30:00",
          status: "completed",
        },
        referenceNow,
      ),
    ).toBe(false);

    const sample = [
      { id: "nov-12", appointment_date: "2026-11-12", start_time: "09:00:00" },
      { id: "nov-09", appointment_date: "2026-11-09", start_time: "15:00:00" },
      { id: "nov-11", appointment_date: "2026-11-11", start_time: "10:30:00" },
    ];
    expect(sortDoctorAppointmentsByTab(sample, "active").map((a) => a.id)).toEqual([
      "nov-09",
      "nov-11",
      "nov-12",
    ]);
    expect(sortDoctorAppointmentsByTab(sample, "completed").map((a) => a.id)).toEqual([
      "nov-12",
      "nov-11",
      "nov-09",
    ]);
    expect(sortDoctorAppointmentsByTab(sample, "cancelled").map((a) => a.id)).toEqual([
      "nov-12",
      "nov-11",
      "nov-09",
    ]);
    expect(sortDoctorAppointmentsByTab(sample, "all").map((a) => a.id)).toEqual([
      "nov-12",
      "nov-11",
      "nov-09",
    ]);
    expect(normalizeDoctorAppointmentStatus("no_show")).toBe("no_show");
    expect(normalizeDoctorAppointmentStatus("no_asistio")).toBe("no_show");
  });

  test("no_show and closed appointments are excluded from reception check-in and shown as Inasistencia in Mi agenda", () => {
    expect(isEligibleForReceptionCheckIn({ status: "confirmed" })).toBe(true);
    expect(isEligibleForReceptionCheckIn({ status: "scheduled" })).toBe(true);
    expect(isEligibleForReceptionCheckIn({ status: "pending" })).toBe(true);
    expect(isEligibleForReceptionCheckIn({ status: "confirmada" })).toBe(true);

    for (const closed of [
      "no_show",
      "no_asistio",
      "cancelled",
      "canceled",
      "cancelada",
      "completed",
      "completada",
    ]) {
      expect(isEligibleForReceptionCheckIn({ status: closed })).toBe(false);
      expect(isEligibleForReceptionCheckIn({ status: "confirmed", rawStatus: closed })).toBe(false);
    }

    expect(normalizeAppointmentStatus("no_show")).toBe("no_show");
    expect(normalizeAppointmentStatus("no_asistio")).toBe("no_show");
    expect(
      appointmentStatus({ ...appointment, status: "no_show" }, now),
    ).toEqual({ label: "Inasistencia", tone: "no_show" });
    expect(
      appointmentStatus({ ...appointment, status: "no_asistio" }, now),
    ).toEqual({ label: "Inasistencia", tone: "no_show" });

    const grouped = groupAppointments([{ ...appointment, status: "no_show" }], now);
    expect(grouped.upcoming).toHaveLength(0);
    expect(grouped.history).toHaveLength(1);
  });
});
