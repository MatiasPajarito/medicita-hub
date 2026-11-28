-- MUST-10: métricas de ocupación y asistencia para el panel administrativo.
--
-- Las políticas RLS de `appointments` solo permiten a cada paciente leer sus propias
-- citas, así que un admin no puede consultarlas directamente. En vez de abrir la tabla
-- completa (con datos de pacientes), se expone una función que devuelve únicamente
-- conteos agregados por médico / día / estado. No incluye pacientes ni notas clínicas.
--
-- Es aditiva: no modifica tablas, políticas ni funciones existentes.
-- Verifica el rol directamente en public.user_roles (no depende de has_role, cuyo
-- esquema varía entre entornos).

CREATE OR REPLACE FUNCTION public.admin_appointment_metrics(_from date, _to date)
RETURNS TABLE (
  doctor_id uuid,
  appointment_date date,
  status text,
  is_past boolean,
  total integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = auth.uid() AND ur.role = 'admin'
  ) THEN
    RAISE EXCEPTION 'Solo los administradores pueden consultar las métricas'
      USING ERRCODE = '42501';
  END IF;

  IF _from IS NULL OR _to IS NULL OR _to < _from OR _to - _from > 366 THEN
    RAISE EXCEPTION 'Rango de fechas inválido (máximo 366 días)'
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT
    a.doctor_id,
    a.appointment_date,
    a.status,
    (a.appointment_date + a.end_time) <= timezone('America/Santiago', now()) AS is_past,
    count(*)::integer AS total
  FROM public.appointments a
  WHERE a.appointment_date BETWEEN _from AND _to
  GROUP BY a.doctor_id, a.appointment_date, a.status, 4;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_appointment_metrics(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_appointment_metrics(date, date) TO authenticated, service_role;
