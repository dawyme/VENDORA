export const dynamic = 'force-dynamic';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../DashboardShell';

export default async function ThemesEntry() {
  const merchant = await requireMerchant();
  const { data, error } = await merchant.client.from('stores').select('id,name').eq('organization_id', merchant.organizationId).order('name');
  if (error) throw new Error('Unable to load stores.');
  const stores = data ?? [];
  if (stores.length === 1) redirect(`/dashboard/stores/${stores[0].id}#theme-manager-title`);
  if (stores.length === 0) redirect('/dashboard/stores');
  return <DashboardShell organizationName={merchant.organizationName} userEmail={merchant.user.email ?? undefined} pageTitle="Themes">
    <section className="page-intro"><div><h1>Choose a store</h1><p>Pick the store whose theme you want to change.</p></div></section>
    <div className="intro-actions">{stores.map((store) => <Link key={store.id} className="button-secondary" href={`/dashboard/stores/${store.id}#theme-manager-title`}>{store.name}</Link>)}</div>
  </DashboardShell>;
}
