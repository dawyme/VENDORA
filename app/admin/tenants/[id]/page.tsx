export const dynamic = 'force-dynamic';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requirePlatformAdmin } from '@/lib/platform-admin';
import { setOrganizationStatus } from '@/app/admin/actions';
import { AdminStatusAction } from '../../AdminStatusAction';

type Organization = { id:string; name:string; created_at:string; status:string; suspension_reason:string|null; member_count:number; store_count:number; members:Array<{ user_id:string; email:string; role:string; joined_at:string }> };
export default async function TenantDetails({ params, searchParams }: { params:Promise<{id:string}>; searchParams:Promise<{message?:string}> }) {
  const [{id},query,{client,role}] = await Promise.all([params,searchParams,requirePlatformAdmin()]);
  const {data,error}=await client.rpc('platform_get_organization',{p_organization_id:id});
  if(error) throw new Error('Unable to load organization details.');
  if(!data) notFound();
  const org=data as Organization;
  return <>
    <div className="admin-backlink"><Link href="/admin/tenants">← Tenant directory</Link><span>/</span> Organization record</div>
    {query.message && <div className="admin-toast" role="status">{query.message}</div>}
    <section className="tenant-detail-hero"><span className="tenant-detail-avatar">{org.name.slice(0,1).toUpperCase()}</span><div className="tenant-detail-title"><span className="admin-eyebrow">ORGANIZATION RECORD</span><h1>{org.name}</h1><span className="tenant-id">{org.id}</span></div><span className={`admin-state ${org.status}`}><i/>{org.status}</span>{role==='SUPER_ADMIN' && <AdminStatusAction action={setOrganizationStatus} fieldName="organization_id" entityId={org.id} currentStatus={org.status} entityLabel={org.name}/>}
    </section>
    {org.status==='suspended' && <div className="suspension-banner"><strong>Tenant suspended</strong><span>{org.suspension_reason || 'No reason was recorded.'}</span></div>}
    <section className="tenant-detail-stats"><article><span>MEMBERS</span><strong>{org.member_count}</strong></article><article><span>STOREFRONTS</span><strong>{org.store_count}</strong></article><article><span>CREATED</span><strong>{new Date(org.created_at).toLocaleDateString()}</strong></article><article><span>BILLING</span><strong>Not configured</strong></article></section>
    <section className="admin-panel"><div className="admin-panel-heading"><div><span className="admin-eyebrow">MEMBERSHIP DIRECTORY</span><h2>People in this workspace</h2><p>Membership roles as recorded in the Vendora organization directory.</p></div></div>{org.members.length?<div className="admin-table-scroll"><table className="admin-table"><thead><tr><th>ACCOUNT</th><th>MEMBERSHIP ROLE</th><th>JOINED</th><th>USER ID</th></tr></thead><tbody>{org.members.map((member)=><tr key={member.user_id}><td><strong>{member.email}</strong></td><td><span className="role-label">{member.role}</span></td><td>{new Date(member.joined_at).toLocaleDateString()}</td><td><small className="tenant-id">{member.user_id}</small></td></tr>)}</tbody></table></div>:<div className="admin-empty-inline"><span>♙</span><div><strong>No organization memberships.</strong><small>This organization has no current members.</small></div></div>}</section>
  </>;
}
