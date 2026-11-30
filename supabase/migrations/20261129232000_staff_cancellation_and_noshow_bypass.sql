-- Bypass de la política de 2 horas de aviso mínimo para Médicos, Recepción y Admin.
-- Mantiene la restricción de 2 horas exclusivamente para pacientes (role = 'patient')
-- y habilita el estado 'no_show' / 'no_asistio' para registro de inasistencias.

-- 1. Limpiar triggers previos de validación sobre public.appointments y eliminar funciones huérfanas
DO $$
DECLARE
  trg record;
BEGIN
  FOR trg IN
    SELECT tgname
    FROM pg_trigger
    WHERE tgrelid = 'public.appointments'::regclass
      AND NOT tgisinternal
      AND tgname <> 'appointments_set_updated_at'
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.appointments;', trg.tgname);
  END LOOP;
END $$;

DROP FUNCTION IF EXISTS public.enforce_appointment_cancellation_window() CASCADE;
DROP FUNCTION IF EXISTS public.check_appointment_minimum_notice() CASCADE;
DROP FUNCTION IF EXISTS public.validate_appointment_modification() CASCADE;

-- 2. Ampliar CHECK constraint de status para permitir 'no_show', 'no_asistio' y 'pending'
ALTER TABLE public.appointments DROP CONSTRAINT IF EXISTS appointments_status_check;
ALTER TABLE public.appointments ADD CONSTRAINT appointments_status_check
  CHECK (status IN (
    'confirmed',
    'pending',
    'scheduled',
    'cancelled',
    'completed',
    'no_show',
    'confirmada',
    'cancelada',
    'completada',
    'no_asistio'
  ));

-- 3. Función y trigger real: public.validate_patient_appointment
CREATE OR REPLACE FUNCTION public.validate_patient_appointment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  s public.doctor_schedules;
  v_now timestamp := timezone('America/Santiago', now());
  v_is_staff_or_doctor boolean := false;
BEGIN
  v_is_staff_or_doctor := (
    auth.role() = 'service_role'
    OR EXISTS (
      SELECT 1 FROM public.doctors d
      WHERE d.id = COALESCE(NEW.doctor_id, OLD.doctor_id)
        AND d.user_id = auth.uid()
    )
    OR EXISTS (
      SELECT 1 FROM public.user_roles ur
      WHERE ur.user_id = auth.uid()
        AND ur.role::text IN ('admin', 'doctor', 'recepcion', 'reception')
    )
  );

  IF TG_OP = 'UPDATE' THEN
    -- Médicos, Recepción y Admin pueden cancelar por fuerza mayor, completar o marcar inasistencia
    -- sin límite de tiempo (incluso en citas pasadas).
    IF v_is_staff_or_doctor THEN
      RETURN NEW;
    END IF;

    -- Restricción de 2 horas aplicada exclusivamente al paciente
    IF OLD.status NOT IN ('confirmed', 'pending', 'scheduled', 'confirmada') THEN
      RAISE EXCEPTION 'Solo puedes modificar citas activas';
    END IF;

    IF (OLD.appointment_date + OLD.start_time) - v_now < interval '2 hours' THEN
      RAISE EXCEPTION 'No es posible cancelar o reagendar con menos de 2 horas de anticipación';
    END IF;

    IF (NEW.appointment_date IS DISTINCT FROM OLD.appointment_date OR NEW.start_time IS DISTINCT FROM OLD.start_time)
       AND (NEW.appointment_date + NEW.start_time) - v_now < interval '2 hours' THEN
      RAISE EXCEPTION 'No es posible cancelar o reagendar con menos de 2 horas de anticipación';
    END IF;

    RETURN NEW;
  END IF;

  -- TG_OP = 'INSERT'
  IF NOT v_is_staff_or_doctor AND (
    auth.uid() IS NULL
    OR NOT EXISTS (SELECT 1 FROM public.patients WHERE id = NEW.patient_id AND user_id = auth.uid())
  ) THEN
    RAISE EXCEPTION 'Debes iniciar sesión con tu cuenta de paciente';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.doctors d
    WHERE d.id = NEW.doctor_id
      AND d.is_active
      AND (to_jsonb(d)->'modalities' IS NULL OR (to_jsonb(d)->'modalities') ? NEW.modality)
  ) THEN
    RAISE EXCEPTION 'Profesional o modalidad no disponible';
  END IF;

  SELECT * INTO s
  FROM public.doctor_schedules
  WHERE doctor_id = NEW.doctor_id
    AND day_of_week = extract(isodow FROM NEW.appointment_date)::int - 1
    AND is_available
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'El profesional no atiende en esa fecha';
  END IF;

  IF NEW.appointment_date + NEW.start_time <= v_now
     OR NEW.start_time < s.start_time
     OR NEW.end_time > s.end_time
     OR NEW.end_time <> NEW.start_time + make_interval(mins => s.slot_duration_minutes)
     OR mod(extract(epoch FROM (NEW.start_time - s.start_time))::int, s.slot_duration_minutes * 60) <> 0
     OR (s.break_start IS NOT NULL AND NEW.start_time < s.break_end AND NEW.end_time > s.break_start) THEN
    RAISE EXCEPTION 'El bloque seleccionado no está disponible';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER validate_patient_appointment
BEFORE INSERT OR UPDATE ON public.appointments
FOR EACH ROW EXECUTE FUNCTION public.validate_patient_appointment();

-- 4. Garantizar permisos y políticas RLS de UPDATE para Médicos, Recepción, Admin y Pacientes
GRANT UPDATE (status, appointment_date, start_time, end_time) ON public.appointments TO authenticated;

DROP POLICY IF EXISTS "Patients cancel own appointments" ON public.appointments;
CREATE POLICY "Patients cancel own appointments" ON public.appointments
  FOR UPDATE TO authenticated
  USING (
    (status IN ('confirmed', 'pending', 'scheduled', 'confirmada') AND EXISTS (
      SELECT 1 FROM public.patients p WHERE p.id = patient_id AND p.user_id = auth.uid()
    ))
    OR EXISTS (SELECT 1 FROM public.doctors d WHERE d.id = doctor_id AND d.user_id = auth.uid())
    OR EXISTS (
      SELECT 1 FROM public.user_roles ur
      WHERE ur.user_id = auth.uid() AND ur.role::text IN ('admin', 'doctor', 'recepcion', 'reception')
    )
  )
  WITH CHECK (
    (status IN ('confirmed', 'pending', 'scheduled', 'cancelled', 'confirmada', 'cancelada') AND EXISTS (
      SELECT 1 FROM public.patients p WHERE p.id = patient_id AND p.user_id = auth.uid()
    ))
    OR EXISTS (SELECT 1 FROM public.doctors d WHERE d.id = doctor_id AND d.user_id = auth.uid())
    OR EXISTS (
      SELECT 1 FROM public.user_roles ur
      WHERE ur.user_id = auth.uid() AND ur.role::text IN ('admin', 'doctor', 'recepcion', 'reception')
    )
  );
