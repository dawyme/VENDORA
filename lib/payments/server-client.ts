import 'server-only';
import { createClient } from '@supabase/supabase-js';

/**
 * The ONLY place a service-role key is used. It is read from a server-only env
 * var, never prefixed with NEXT_PUBLIC_, never imported by client code, and used
 * exclusively to call narrow SECURITY DEFINER payment RPCs that re-validate their
 * own inputs. No tenant authorization decision is delegated to the caller.
 */
export function paymentServiceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error('Payment processing credentials are not configured.');
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
