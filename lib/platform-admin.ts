import 'server-only';
import { redirect } from 'next/navigation';
import { supabase } from '@/lib/supabase/server';

export type PlatformRole = 'SUPER_ADMIN' | 'PLATFORM_ADMIN';
const platformRoles = new Set<PlatformRole>(['SUPER_ADMIN', 'PLATFORM_ADMIN']);

export function isMissingPlatformRpc(error: { code?: string; message?: string }) {
  return error.code === 'PGRST202' || error.code === '42883' || /function .*platform_(my_role|user_is_active).* does not exist|could not find the function/i.test(error.message ?? '');
}

export async function readPlatformRole(client: Awaited<ReturnType<typeof supabase>>): Promise<PlatformRole | null> {
  const { data, error } = await client.rpc('platform_my_role');
  if (error && !isMissingPlatformRpc(error)) throw new Error('Unable to verify platform access.');
  if (error || typeof data !== 'string' || !platformRoles.has(data as PlatformRole)) return null;
  return data as PlatformRole;
}

export async function requirePlatformAdmin() {
  const client = await supabase({ readOnly: true });
  const { data: { user } } = await client.auth.getUser();
  if (!user || !user.email_confirmed_at) redirect('/login');
  const { data: active, error: activeError } = await client.rpc('platform_user_is_active');
  if (activeError && isMissingPlatformRpc(activeError)) redirect('/platform-console-unavailable?reason=database-functions');
  if (activeError) redirect('/platform-console-unavailable?reason=verification');
  if (active !== true) redirect('/access-suspended');
  const { data: role, error: roleError } = await client.rpc('platform_my_role');
  if (roleError && isMissingPlatformRpc(roleError)) redirect('/platform-console-unavailable?reason=database-functions');
  if (roleError) redirect('/platform-console-unavailable?reason=verification');
  if (typeof role !== 'string' || !platformRoles.has(role as PlatformRole)) redirect('/dashboard?message=Platform+administrator+access+required.');
  return { client, user, role: role as PlatformRole };
}
