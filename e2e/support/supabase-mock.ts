import type { BrowserContext, Request, Route } from "@playwright/test";
import { nextWeekMonday } from "./dates";

/**
 * Simulación en memoria de Supabase (Auth + PostgREST) para las pruebas E2E.
 *
 * Intercepta todo el tráfico hacia `https://*.supabase.co` a nivel de BrowserContext, de modo que
 * la app real (compilada sin cambios) conversa con un "backend" determinista:
 *   - /auth/v1/token, /auth/v1/user, /auth/v1/logout   -> sesión del paciente de prueba
 *   - /rest/v1/<tabla>  (GET / POST / PATCH / DELETE)   -> tablas en memoria con filtros PostgREST
 *   - /rest/v1/rpc/booked_clinical_slots                -> horas ocupadas de todos los pacientes
 *
 * Además emula la restricción de exclusión de la BD (no solapar citas del mismo médico), que es la
 * autoridad real contra dobles reservas (error 23P01).
 */

export type Row = Record<string, unknown>;

export const TEST_USER = {
  id: "00000000-0000-4000-8000-0000000000a1",
  email: "paciente.e2e@medicita.test",
  password: "Clave-E2E-123",
} as const;

export const TEST_PATIENT_ID = "00000000-0000-4000-8000-0000000000b1";
export const OTHER_PATIENT_ID = "00000000-0000-4000-8000-0000000000b2";
export const TEST_DOCTOR = {
  id: "00000000-0000-4000-8000-0000000000d1",
  full_name: "Dra. Carolina Mena",
  specialty: "Cardiología",
  price: 35000,
} as const;

export interface MockState {
  doctors: Row[];
  doctor_schedules: Row[];
  patients: Row[];
  appointments: Row[];
  user_roles: Row[];
  /** Peticiones recibidas (útil para depurar). */
  log: string[];
}

export interface SupabaseMock {
  state: MockState;
  /** Citas del paciente de prueba (excluye las de otros pacientes). */
  myAppointments(): Row[];
  /** Agrega una cita (por defecto confirmada) directamente en la "BD". */
  addAppointment(partial: Row): Row;
}

function seedState(): MockState {
  const schedules: Row[] = Array.from({ length: 7 }, (_, day) => ({
    id: `sch-${day}`,
    doctor_id: TEST_DOCTOR.id,
    day_of_week: day,
    is_available: true,
    start_time: "09:00:00",
    end_time: "18:00:00",
    break_start: "13:00:00",
    break_end: "14:00:00",
    slot_duration_minutes: 30,
  }));

  const busyDate = nextWeekMonday();
  return {
    doctors: [
      {
        id: TEST_DOCTOR.id,
        user_id: null,
        full_name: TEST_DOCTOR.full_name,
        specialty: TEST_DOCTOR.specialty,
        city: "Santiago",
        bio: "Cardióloga con 10 años de experiencia.",
        license_number: "SIS-12345",
        price: TEST_DOCTOR.price,
        consultation_fee: TEST_DOCTOR.price,
        photo_url: null,
        is_active: true,
      },
    ],
    doctor_schedules: schedules,
    patients: [
      {
        id: TEST_PATIENT_ID,
        user_id: TEST_USER.id,
        full_name: "Paciente E2E",
        rut_dni: "12345678-5",
        birth_date: "1990-01-01",
        email: TEST_USER.email,
        phone: "",
      },
    ],
    // Otro paciente ya tiene reservado el lunes de la próxima semana a las 10:00.
    appointments: [
      {
        id: "appt-otro-paciente",
        doctor_id: TEST_DOCTOR.id,
        patient_id: OTHER_PATIENT_ID,
        appointment_date: busyDate,
        start_time: "10:00:00",
        end_time: "10:30:00",
        modality: "presencial",
        status: "confirmed",
      },
    ],
    user_roles: [],
    log: [],
  };
}

// ---------------------------------------------------------------------------------------------
// Helpers de protocolo
// ---------------------------------------------------------------------------------------------

const CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS",
  "access-control-expose-headers": "content-range",
};

const ACTIVE = new Set(["confirmed", "pending", "scheduled", "confirmada"]);

function b64url(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function fakeJwt(userId: string): string {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url({
    sub: userId,
    role: "authenticated",
    aud: "authenticated",
    exp,
  })}.mock-signature`;
}

function userObject() {
  return {
    id: TEST_USER.id,
    aud: "authenticated",
    role: "authenticated",
    email: TEST_USER.email,
    email_confirmed_at: "2026-01-01T00:00:00Z",
    phone: "",
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: {},
    identities: [],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

function sessionObject() {
  return {
    access_token: fakeJwt(TEST_USER.id),
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    refresh_token: "mock-refresh-token",
    user: userObject(),
  };
}

function json(route: Route, status: number, body: unknown, extra: Record<string, string> = {}) {
  return route.fulfill({
    status,
    headers: { ...CORS, "content-type": "application/json", ...extra },
    body: body === undefined ? "" : JSON.stringify(body),
  });
}

// ---------------------------------------------------------------------------------------------
// Mini motor de filtros PostgREST (eq, neq, gt, gte, lt, lte, in, is)
// ---------------------------------------------------------------------------------------------

function parseInList(raw: string): string[] {
  const inner = raw.replace(/^\(/, "").replace(/\)$/, "");
  return inner
    .split(",")
    .map((v) => v.trim().replace(/^"(.*)"$/, "$1"))
    .filter((v) => v.length > 0);
}

function matches(cell: unknown, op: string, value: string): boolean {
  const text = cell === null || cell === undefined ? null : String(cell);
  switch (op) {
    case "eq":
      return text === value;
    case "neq":
      return text !== value;
    case "gt":
      return text !== null && text > value;
    case "gte":
      return text !== null && text >= value;
    case "lt":
      return text !== null && text < value;
    case "lte":
      return text !== null && text <= value;
    case "in":
      return text !== null && parseInList(value).includes(text);
    case "is":
      return value === "null" ? text === null : text !== null;
    default:
      return true; // operador no soportado: no filtra (el log lo deja a la vista)
  }
}

const RESERVED = new Set(["select", "order", "limit", "offset", "on_conflict", "columns"]);

function applyFilters(rows: Row[], params: URLSearchParams): Row[] {
  let out = rows;
  for (const [key, raw] of params) {
    if (RESERVED.has(key)) continue;
    const dot = raw.indexOf(".");
    if (dot < 0) continue;
    const op = raw.slice(0, dot);
    const value = raw.slice(dot + 1);
    out = out.filter((row) => matches(row[key], op, value));
  }
  return out;
}

function applyOrder(rows: Row[], params: URLSearchParams): Row[] {
  const specs = params
    .getAll("order")
    .flatMap((o) => o.split(","))
    .map((s) => s.split("."))
    .filter((p) => p[0]);
  if (specs.length === 0) return rows;
  return [...rows].sort((a, b) => {
    for (const [col = "", dir = "asc"] of specs) {
      const av = String(a[col] ?? "");
      const bv = String(b[col] ?? "");
      if (av === bv) continue;
      return (av < bv ? -1 : 1) * (dir === "desc" ? -1 : 1);
    }
    return 0;
  });
}

// ---------------------------------------------------------------------------------------------
// Instalación del mock
// ---------------------------------------------------------------------------------------------

export async function installSupabaseMock(context: BrowserContext): Promise<SupabaseMock> {
  const state = seedState();
  let idCounter = 0;
  const nextId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${++idCounter}`;

  const overlaps = (a: Row, b: Row) =>
    a["doctor_id"] === b["doctor_id"] &&
    a["appointment_date"] === b["appointment_date"] &&
    String(a["start_time"]).slice(0, 5) < String(b["end_time"]).slice(0, 5) &&
    String(b["start_time"]).slice(0, 5) < String(a["end_time"]).slice(0, 5);

  const tableOf = (name: string): Row[] | undefined => {
    const t = (state as unknown as Record<string, unknown>)[name];
    return Array.isArray(t) ? (t as Row[]) : undefined;
  };

  /** Adjunta el médico embebido cuando el select incluye `doctors(...)`. */
  const withEmbeds = (table: string, rows: Row[], select: string | null): Row[] => {
    if (table !== "appointments" || !select?.includes("doctors(")) return rows;
    return rows.map((r) => ({
      ...r,
      doctors: state.doctors.find((d) => d["id"] === r["doctor_id"]) ?? null,
    }));
  };

  const respondRows = (route: Route, request: Request, rows: Row[], status = 200) => {
    const wantsObject = (request.headers()["accept"] ?? "").includes("vnd.pgrst.object+json");
    const range = { "content-range": rows.length ? `0-${rows.length - 1}/${rows.length}` : "*/0" };
    if (!wantsObject) return json(route, status, rows, range);
    if (rows.length === 1) return json(route, status, rows[0], range);
    return json(route, 406, {
      code: "PGRST116",
      details: `The result contains ${rows.length} rows`,
      hint: null,
      message: "JSON object requested, multiple (or no) rows returned",
    });
  };

  async function handleRest(route: Route, request: Request, url: URL) {
    const method = request.method();
    const path = url.pathname.replace(/^\/rest\/v1\//, "");

    if (path.startsWith("rpc/")) {
      const fn = path.slice(4);
      if (fn === "booked_clinical_slots") {
        const body = (request.postDataJSON() ?? {}) as Record<string, string>;
        const busy = state.appointments
          .filter(
            (a) =>
              a["doctor_id"] === body["_doctor_id"] &&
              ACTIVE.has(String(a["status"])) &&
              String(a["appointment_date"]) >= String(body["_from"]) &&
              String(a["appointment_date"]) <= String(body["_to"]),
          )
          .map((a) => ({
            appointment_date: a["appointment_date"],
            start_time: a["start_time"],
            end_time: a["end_time"],
          }));
        return json(route, 200, busy);
      }
      return json(route, 404, {
        code: "PGRST202",
        message: `rpc ${fn} no simulada`,
        details: null,
      });
    }

    const table = tableOf(path);
    if (!table) {
      // Tabla no simulada: respuesta vacía para que la UI degrade con elegancia.
      state.log.push(`TABLA NO SIMULADA: ${method} ${path}`);
      return method === "GET" ? json(route, 200, []) : json(route, 204, undefined);
    }

    const select = url.searchParams.get("select");
    const wantsRepresentation = (request.headers()["prefer"] ?? "").includes(
      "return=representation",
    );

    if (method === "GET" || method === "HEAD") {
      const rows = applyOrder(applyFilters(table, url.searchParams), url.searchParams);
      return respondRows(route, request, withEmbeds(path, rows, select));
    }

    if (method === "POST") {
      const payload = request.postDataJSON() as Row | Row[];
      const incoming = Array.isArray(payload) ? payload : [payload];
      const created: Row[] = [];
      for (const item of incoming) {
        const row: Row = { id: nextId(path), created_at: new Date().toISOString(), ...item };
        if (
          path === "appointments" &&
          table.some(
            (existing) => ACTIVE.has(String(existing["status"])) && overlaps(existing, row),
          )
        ) {
          return json(route, 409, {
            code: "23P01",
            message:
              'conflicting key value violates exclusion constraint "appointments_no_overlap"',
            details: null,
            hint: null,
          });
        }
        created.push(row);
      }
      table.push(...created);
      return wantsRepresentation
        ? respondRows(route, request, created, 201)
        : json(route, 201, undefined);
    }

    if (method === "PATCH") {
      const patch = request.postDataJSON() as Row;
      const targets = applyFilters(table, url.searchParams);
      for (const row of targets) Object.assign(row, patch);
      return wantsRepresentation
        ? respondRows(route, request, targets)
        : json(route, 204, undefined);
    }

    if (method === "DELETE") {
      const targets = new Set(applyFilters(table, url.searchParams));
      for (let i = table.length - 1; i >= 0; i -= 1)
        if (targets.has(table[i] as Row)) table.splice(i, 1);
      return json(route, 204, undefined);
    }

    return json(route, 405, { message: `Método ${method} no soportado por el mock` });
  }

  async function handleAuth(route: Route, request: Request, url: URL) {
    const path = url.pathname.replace(/^\/auth\/v1\//, "");
    const method = request.method();

    if (path === "token") {
      const grant = url.searchParams.get("grant_type");
      if (grant === "password") {
        const body = request.postDataJSON() as { email?: string; password?: string };
        if (body.email === TEST_USER.email && body.password === TEST_USER.password) {
          return json(route, 200, sessionObject());
        }
        return json(route, 400, {
          code: 400,
          error_code: "invalid_credentials",
          msg: "Invalid login credentials",
          message: "Invalid login credentials",
        });
      }
      return json(route, 200, sessionObject()); // refresh_token
    }
    if (path === "user" && method === "GET") {
      const auth = request.headers()["authorization"] ?? "";
      if (!auth.startsWith("Bearer ey")) {
        return json(route, 401, { code: 401, error_code: "bad_jwt", msg: "invalid JWT" });
      }
      return json(route, 200, userObject());
    }
    if (path === "logout") return json(route, 204, undefined);
    if (path === "settings") return json(route, 200, { external: {}, disable_signup: false });
    return json(route, 404, { msg: `auth ${path} no simulado` });
  }

  await context.route(/^https:\/\/[^/]+\.supabase\.co\//, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      return route.fulfill({
        status: 204,
        headers: {
          ...CORS,
          "access-control-allow-headers":
            request.headers()["access-control-request-headers"] ?? "*",
          "access-control-max-age": "600",
        },
      });
    }
    const url = new URL(request.url());
    state.log.push(`${request.method()} ${url.pathname}${url.search}`);
    if (url.pathname.startsWith("/auth/v1/")) return handleAuth(route, request, url);
    if (url.pathname.startsWith("/rest/v1/")) return handleRest(route, request, url);
    return json(route, 404, { message: `Ruta no simulada: ${url.pathname}` });
  });

  return {
    state,
    myAppointments: () => state.appointments.filter((a) => a["patient_id"] === TEST_PATIENT_ID),
    addAppointment: (partial) => {
      const row: Row = {
        id: nextId("appt"),
        doctor_id: TEST_DOCTOR.id,
        patient_id: TEST_PATIENT_ID,
        modality: "presencial",
        status: "confirmed",
        ...partial,
      };
      state.appointments.push(row);
      return row;
    },
  };
}
