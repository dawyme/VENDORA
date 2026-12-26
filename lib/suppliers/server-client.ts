import 'server-only';
import { createClient } from '@supabase/supabase-js';

/**
 * The ONLY place a service-role key is used for supplier operations. It is
 * read from a server-only env var, never prefixed with NEXT_PUBLIC_, never
 * imported by client code, and used exclusively to call narrow SECURITY DEFINER
 * supplier RPCs that re-validate organization membership and ownership.
 */
export function supplierServiceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Supplier processing credentials are not configured.');
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
