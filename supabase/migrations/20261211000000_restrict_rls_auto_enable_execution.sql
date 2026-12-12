-- Keep rls_auto_enable() available to the PostgreSQL event-trigger mechanism,
-- but prevent direct invocation through PostgREST or client roles.
-- Fresh Supabase projects do not necessarily have the custom event-trigger
-- function installed, so this migration must safely no-op when it is absent.
DO $$
BEGIN
  IF to_regprocedure('public.rls_auto_enable()') IS NOT NULL THEN
    EXECUTE 'REVOKE EXECUTE ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated';
  END IF;
END;
$$;
