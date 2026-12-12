-- Instructors need their own active profile to open the web and mobile dashboards.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policy
    WHERE polrelid = 'public.perfiles'::regclass
      AND polname = 'Instructor: ve solo su perfil activo'
  ) THEN
    CREATE POLICY "Instructor: ve solo su perfil activo"
      ON public.perfiles FOR SELECT TO authenticated
      USING (id = (SELECT auth.uid()) AND rol = 'instructor' AND activo IS TRUE);
  END IF;
END;
$$;
