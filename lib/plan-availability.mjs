/** True only for a PostgREST/PostgreSQL error identifying the requested missing RPC. */
export function isMissingRpc(error, functionName) {
  if (!error || !['PGRST202', '42883'].includes(error.code)) return false;
  return typeof error.message === 'string'
    && error.message.toLowerCase().includes(functionName.toLowerCase());
}

/**
 * `platform_public_plans` intentionally returns only publicly available plans.
 * Verify the complete Starter promise before advertising or provisioning it.
 */
export function hasProvisionedFreeStarter(plans) {
  if (!Array.isArray(plans)) return false;
  return plans.some((plan) => {
    const limits = plan?.entitlements?.limits;
    return plan?.code === 'starter'
      && plan.name === 'Starter'
      && plan.currency === 'USD'
      && plan.monthly_price_minor === 0
      && plan.annual_price_minor === 0
      && Number(limits?.organizations) === 1
      && Number(limits?.stores) === 1;
  });
}

/**
 * Store creation requires a valid entitlement summary. Missing or malformed
 * enforcement data must never be treated as an unlimited plan.
 */
export function hasEnforceableStoreEntitlement(summary) {
  const storeLimit = Number(summary?.limits?.stores);
  return Boolean(summary?.organization_id)
    && Number.isInteger(storeLimit)
    && storeLimit >= 1;
}

/**
 * Read public Starter availability. Only a missing named RPC is a normal
 * unavailable state; all other database errors remain visible to the caller.
 * @param {{ rpc: (name: string) => PromiseLike<{ data: unknown, error: { code?: string, message?: string } | null }> }} client
 */
export async function readFreeStarterProvisioning(client) {
  const { data, error } = await client.rpc('platform_public_plans');
  if (error) {
    if (isMissingRpc(error, 'platform_public_plans')) return false;
    throw new Error('Unable to verify Free Starter availability.');
  }
  return hasProvisionedFreeStarter(data);
}
