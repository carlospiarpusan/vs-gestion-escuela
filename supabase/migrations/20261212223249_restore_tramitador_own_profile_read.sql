-- Tramitadores cannot use a school or branch policy to read their own profiles.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policy
    WHERE polrelid = 'public.perfiles'::regclass
      AND polname = 'Tramitador: ve solo su perfil activo'
  ) THEN
    CREATE POLICY "Tramitador: ve solo su perfil activo"
      ON public.perfiles FOR SELECT TO authenticated
      USING (id = (SELECT auth.uid()) AND rol = 'tramitador' AND activo IS TRUE);
  END IF;
END;
$$;
