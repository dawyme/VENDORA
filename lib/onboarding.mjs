/**
 * PostgREST starts a new database transaction for each RPC request. Retry only
 * known retryable failures; the database rejects differing input separately.
 * @param {import('@supabase/supabase-js').SupabaseClient} client
 * @param {string} name
 */
export async function createInitialBusiness(client, name) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await client.rpc('create_merchant_organization', { business_name: name });
    if (!result.error || (result.error.code !== 'P1001' && result.error.code !== '40001')) return result;
  }
  return { error: { code: 'RETRY_EXHAUSTED' } };
}
