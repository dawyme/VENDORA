'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requirePlatformAdmin } from '@/lib/platform-admin';
import { PROVIDER_STATUSES } from '@/lib/payments/types';

/**
 * Admin Provider Directory status changes are audited in an append-only event
 * table. This does not change platform-admin roles or privileges, and does not
 * create credentials, adapters or live connectivity by itself.
 */
export async function updateProviderDirectoryStatusAction(form: FormData) {
  const { client, role } = await requirePlatformAdmin();
  if (role !== 'SUPER_ADMIN' && role !== 'PLATFORM_ADMIN') {
    redirect('/admin/providers?message=' + encodeURIComponent('Platform administrator access required.'));
  }
  const code = String(form.get('provider_code') ?? '').trim();
  const status = String(form.get('status') ?? '').trim();
  const reason = String(form.get('reason') ?? '').trim();
  const health = String(form.get('health_status') ?? 'unconfigured').trim();
  if (!code || !(PROVIDER_STATUSES as readonly string[]).includes(status)) {
    redirect('/admin/providers?message=' + encodeURIComponent('Select a provider and one of the seven directory statuses.'));
  }
  if (reason.length < 3 || reason.length > 500) {
    redirect('/admin/providers?message=' + encodeURIComponent('Provide a status-change reason between 3 and 500 characters.'));
  }
  if (!['healthy', 'degraded', 'unconfigured', 'unavailable'].includes(health)) {
    redirect('/admin/providers?message=' + encodeURIComponent('Select a valid integration health state.'));
  }
  const { error } = await client.rpc('update_payment_provider_directory_status', {
    p_provider_code: code,
    p_new_status: status,
    p_reason: reason,
    p_health_status: health,
  });
  if (error) redirect('/admin/providers?message=' + encodeURIComponent('Directory status could not be updated. The RPC enforces authorization and adapter/webhook gates.'));
  revalidatePath('/admin/providers');
  revalidatePath('/dashboard/payments');
  redirect('/admin/providers?saved=' + encodeURIComponent('Provider directory status updated and audited.'));
}
