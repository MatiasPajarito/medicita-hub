import { describe, expect, test } from "vitest";
import { MANUALS, manualsForRole } from "./manuals";

describe("manualsForRole", () => {
  test("paciente y visitantes ven el manual del paciente", () => {
    expect(manualsForRole("patient")).toEqual([MANUALS.patient]);
    expect(manualsForRole(null)).toEqual([MANUALS.patient]);
    expect(manualsForRole(undefined)).toEqual([MANUALS.patient]);
  });

  test("médico ve su manual", () => {
    expect(manualsForRole("doctor")).toEqual([MANUALS.doctor]);
  });

  test("recepción ve la guía operativa", () => {
    expect(manualsForRole("recepcion")).toEqual([MANUALS.operations]);
  });

  test("administración ve la guía operativa y los demás manuales", () => {
    expect(manualsForRole("admin").map((m) => m.id)).toEqual(["operations", "doctor", "patient"]);
  });

  test("todos los enlaces apuntan a PDFs dentro de /manuales/", () => {
    for (const manual of Object.values(MANUALS)) {
      expect(manual.href).toMatch(/^\/manuales\/[\w-]+\.pdf$/);
    }
  });
});
