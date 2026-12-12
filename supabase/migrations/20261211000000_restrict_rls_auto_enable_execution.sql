-- Keep rls_auto_enable() available to the PostgreSQL event-trigger mechanism,
-- but prevent direct invocation through PostgREST or client roles.
-- The existing ensure_rls event trigger is intentionally left untouched.
REVOKE EXECUTE ON FUNCTION public.rls_auto_enable() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.rls_auto_enable() FROM anon;
REVOKE EXECUTE ON FUNCTION public.rls_auto_enable() FROM authenticated;
