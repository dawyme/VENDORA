'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requirePlatformAdmin } from '@/lib/platform-admin';

/** Explicitly authorized SUPER_ADMIN-only reconciliation; the RPC also enforces this. */
export async function runPlatformReconciliation(form: FormData) {
  const { client, role } = await requirePlatformAdmin();
  if (role !== 'SUPER_ADMIN') redirect('/admin/finance?message=' + encodeURIComponent('Only a SUPER_ADMIN may run platform reconciliation.'));
  const reason = String(form.get('reason') ?? '').trim();
  if (reason.length < 3 || reason.length > 300) {
    redirect('/admin/finance?message=' + encodeURIComponent('Provide a reconciliation reason between 3 and 300 characters.'));
  }
  const { data, error } = await client.rpc('platform_run_reconciliation', { p_reason: reason });
  if (error) redirect('/admin/finance?message=' + encodeURIComponent('Reconciliation could not be completed. The RPC enforces super-admin authorization.'));
  const result = data as { status?: string; findings?: number } | null;
  revalidatePath('/admin/finance');
  revalidatePath('/admin/finance/audit');
  redirect(`/admin/finance?saved=${encodeURIComponent(`Reconciliation ${result?.status ?? 'completed'}: ${result?.findings ?? 0} findings recorded and audited.`)}`);
}
