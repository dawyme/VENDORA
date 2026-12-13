export const dynamic = 'force-dynamic';
import Link from 'next/link';
import { requirePlatformAdmin } from '@/lib/platform-admin';
import { setOrganizationStatus } from '@/app/admin/actions';
import { AdminStatusAction } from '../AdminStatusAction';

type Tenant = { organization_id: string; organization_name: string; tenant_status: string; created_at: string; member_count: number; store_count: number; published_store_count: number };
export default async function TenantDirectory({ searchParams }: { searchParams: Promise<{ q?: string; message?: string }> }) {
  const [{ client, role }, query] = await Promise.all([requirePlatformAdmin(), searchParams]);
  const search = (query.q ?? '').trim();
  const { data, error } = await client.rpc('platform_search_organizations', { p_query: search || null, p_limit: 100 });
  if (error) throw new Error('Unable to search platform tenants.');
  const tenants = (data ?? []) as Tenant[];
  return <>
    <section className="admin-page-heading"><div><span className="admin-eyebrow">TENANT MANAGEMENT</span><h1>Organizations, <em>in focus.</em></h1><p>Review business workspaces and their real store and member counts.</p></div><span className="admin-count-stamp">{tenants.length} RESULT{tenants.length === 1 ? '' : 'S'}</span></section>
    {query.message && <div className="admin-toast" role="status">{query.message}</div>}
    <section className="admin-panel tenant-directory-panel"><form className="admin-filter-bar" method="get"><label><span className="sr-only">Search organizations</span><span>⌕</span><input name="q" defaultValue={search} placeholder="Search organization name"/><button type="submit">Search</button></label><span>Showing up to 100 matching organizations</span></form>
      {tenants.length ? <div className="admin-table-scroll"><table className="admin-table"><thead><tr><th>ORGANIZATION</th><th>STATUS</th><th>MEMBERS</th><th>STORES</th><th>CREATED</th><th>CONTROL</th></tr></thead><tbody>{tenants.map((tenant) => <tr key={tenant.organization_id}><td><Link className="tenant-name-link" href={`/admin/tenants/${tenant.organization_id}`}><span className="tenant-avatar">{tenant.organization_name.slice(0,1).toUpperCase()}</span><span><strong>{tenant.organization_name}</strong><small>{tenant.organization_id}</small></span></Link></td><td><span className={`admin-state ${tenant.tenant_status}`}><i/>{tenant.tenant_status}</span></td><td>{tenant.member_count.toLocaleString()}</td><td><strong>{tenant.store_count}</strong><small className="table-subline">{tenant.published_store_count} published</small></td><td>{new Date(tenant.created_at).toLocaleDateString()}</td><td>{role === 'SUPER_ADMIN' ? <AdminStatusAction action={setOrganizationStatus} fieldName="organization_id" entityId={tenant.organization_id} currentStatus={tenant.tenant_status} entityLabel={tenant.organization_name}/> : <span className="restricted-control">SUPER_ADMIN ONLY</span>}</td></tr>)}</tbody></table></div> : <div className="admin-empty-state"><span>▦</span><h2>No organizations match.</h2><p>Try a different search. Tenant counts are queried from actual organization records.</p></div>}
    </section>
    <div className="admin-security-note"><span>◈</span><p>Suspending a tenant blocks its authenticated organization data through RLS, prevents store updates and hides public storefront projections. Each status change requires a reason and creates an immutable audit event.</p></div>
  </>;
}
