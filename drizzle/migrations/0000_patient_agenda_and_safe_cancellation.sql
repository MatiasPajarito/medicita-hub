CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE TABLE public.appointments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 patient_id uuid NOT NULL REFERENCES public.patients(id),
 doctor_id uuid NOT NULL REFERENCES public.doctors(id),
 appointment_date date NOT NULL,
 start_time time NOT NULL,
 end_time time NOT NULL,
 modality text NOT NULL CHECK (modality IN ('presencial','telemedicina')),
 status text NOT NULL DEFAULT 'confirmada' CHECK (status IN ('confirmed','pending','scheduled','cancelled','completed','no_show','confirmada','cancelada','completada','no_asistio')),
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK (end_time > start_time),
 EXCLUDE USING gist (doctor_id WITH =, tsrange(appointment_date+start_time,appointment_date+end_time,'[)') WITH &&) WHERE (status IN ('confirmed','pending','scheduled','confirmada'))
);
GRANT SELECT, INSERT ON public.appointments TO authenticated;
GRANT UPDATE (status, appointment_date, start_time, end_time) ON public.appointments TO authenticated;
GRANT ALL ON public.appointments TO service_role;
ALTER TABLE public.appointments ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Patients read own appointments" ON public.appointments FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM public.patients p WHERE p.id=patient_id AND p.user_id=auth.uid()) OR EXISTS (SELECT 1 FROM public.doctors d WHERE d.id=doctor_id AND d.user_id=auth.uid()) OR EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id=auth.uid() AND ur.role::text IN ('admin','doctor','recepcion','reception')));
CREATE POLICY "Patients book own appointments" ON public.appointments FOR INSERT TO authenticated WITH CHECK (status IN ('confirmed','pending','scheduled','confirmada') AND EXISTS (SELECT 1 FROM public.patients p WHERE p.id=patient_id AND p.user_id=auth.uid()));
CREATE POLICY "Patients cancel own appointments" ON public.appointments FOR UPDATE TO authenticated USING (
  (status IN ('confirmed','pending','scheduled','confirmada') AND EXISTS (SELECT 1 FROM public.patients p WHERE p.id=patient_id AND p.user_id=auth.uid()))
  OR EXISTS (SELECT 1 FROM public.doctors d WHERE d.id=doctor_id AND d.user_id=auth.uid())
  OR EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id=auth.uid() AND ur.role::text IN ('admin','doctor','recepcion','reception'))
) WITH CHECK (
  (status IN ('confirmed','pending','scheduled','cancelled','confirmada','cancelada') AND EXISTS (SELECT 1 FROM public.patients p WHERE p.id=patient_id AND p.user_id=auth.uid()))
  OR EXISTS (SELECT 1 FROM public.doctors d WHERE d.id=doctor_id AND d.user_id=auth.uid())
  OR EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id=auth.uid() AND ur.role::text IN ('admin','doctor','recepcion','reception'))
);
DROP FUNCTION IF EXISTS public.enforce_appointment_cancellation_window() CASCADE;
CREATE OR REPLACE FUNCTION public.validate_patient_appointment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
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
     AND ur.role::text IN ('admin','doctor','recepcion','reception')
  )
 );

 IF TG_OP='UPDATE' THEN
  -- Médicos, Recepción y Admin están exentos del límite de 2 horas (pueden cancelar por fuerza mayor,
  -- atender o marcar inasistencia incluso en citas pasadas).
  IF v_is_staff_or_doctor THEN
   RETURN NEW;
  END IF;

  -- Restricción de 2 horas aplicada exclusivamente al rol 'patient'
  IF OLD.status NOT IN ('confirmed','pending','scheduled','confirmada') THEN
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

 IF NOT v_is_staff_or_doctor AND (auth.uid() IS NULL OR NOT EXISTS(SELECT 1 FROM public.patients WHERE id=NEW.patient_id AND user_id=auth.uid())) THEN
  RAISE EXCEPTION 'Debes iniciar sesión con tu cuenta de paciente';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.doctors d WHERE d.id=NEW.doctor_id AND d.is_active AND (to_jsonb(d)->'modalities' IS NULL OR (to_jsonb(d)->'modalities') ? NEW.modality)) THEN
  RAISE EXCEPTION 'Profesional o modalidad no disponible';
 END IF;
 SELECT * INTO s FROM public.doctor_schedules WHERE doctor_id=NEW.doctor_id AND day_of_week=extract(isodow FROM NEW.appointment_date)::int-1 AND is_available FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'El profesional no atiende en esa fecha'; END IF;
 IF NEW.appointment_date+NEW.start_time<=v_now OR NEW.start_time<s.start_time OR NEW.end_time>s.end_time OR NEW.end_time<>NEW.start_time+make_interval(mins=>s.slot_duration_minutes) OR mod(extract(epoch FROM (NEW.start_time-s.start_time))::int,s.slot_duration_minutes*60)<>0 OR (s.break_start IS NOT NULL AND NEW.start_time<s.break_end AND NEW.end_time>s.break_start) THEN
  RAISE EXCEPTION 'El bloque seleccionado no está disponible';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER validate_patient_appointment BEFORE INSERT OR UPDATE ON public.appointments FOR EACH ROW EXECUTE FUNCTION public.validate_patient_appointment();
CREATE FUNCTION public.booked_clinical_slots(_doctor_id uuid,_from date,_to date) RETURNS TABLE(appointment_date date,start_time time,end_time time) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$ SELECT a.appointment_date,a.start_time,a.end_time FROM public.appointments a JOIN public.doctors d ON d.id=a.doctor_id WHERE d.is_active AND a.doctor_id=_doctor_id AND a.status IN ('confirmed','scheduled','confirmada') AND a.appointment_date BETWEEN _from AND _to AND _to-_from BETWEEN 0 AND 90 $$;
REVOKE ALL ON FUNCTION public.booked_clinical_slots(uuid,date,date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.booked_clinical_slots(uuid,date,date) TO anon,authenticated;
CREATE POLICY "Patients read doctors of own appointments" ON public.doctors FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM public.appointments a JOIN public.patients p ON p.id=a.patient_id WHERE a.doctor_id=doctors.id AND p.user_id=auth.uid()));