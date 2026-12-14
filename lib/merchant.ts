import 'server-only';
import { redirect } from 'next/navigation';
import { supabase } from '@/lib/supabase/server';
import { isMissingPlatformRpc, readPlatformRole } from '@/lib/platform-admin';

export async function requireMerchant() {
  const client = await supabase({ readOnly: true });
  const { data: { user } } = await client.auth.getUser();
  if (!user || !user.email_confirmed_at) redirect('/login');
  const { data: active, error: activeError } = await client.rpc('platform_user_is_active');
  if (activeError && !isMissingPlatformRpc(activeError)) throw new Error('Unable to verify account access.');
  if (!activeError && active === false) redirect('/access-suspended');
  if (await readPlatformRole(client)) redirect('/admin');
  const { data: onboarding, error: onboardingError } = await client
    .from('initial_merchant_onboardings').select('organization_id').eq('user_id', user.id).maybeSingle();
  if (onboardingError) throw new Error('Unable to verify your business access.');
  if (!onboarding) redirect('/onboarding');
  const { data: membership, error } = await client.from('organization_members')
    .select('role, organizations(name)').eq('user_id', user.id).eq('organization_id', onboarding.organization_id).maybeSingle();
  if (error || !membership) throw new Error('Unable to verify your business access.');
  return { client, user, organizationId: onboarding.organization_id, role: membership.role, organizationName: (membership.organizations as unknown as { name: string } | null)?.name ?? 'Your business' };
}
