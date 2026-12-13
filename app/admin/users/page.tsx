export const dynamic='force-dynamic';
import {requirePlatformAdmin} from '@/lib/platform-admin';
import {setPlatformUserStatus} from '@/app/admin/actions';
import {AdminStatusAction} from '../AdminStatusAction';

type PlatformUser={user_id:string;email:string;display_name:string|null;email_verified:boolean;account_status:string;created_at:string;platform_role:string|null;memberships:Array<{organization_id:string;organization_name:string;role:string}>};
export default async function PlatformUsers({searchParams}:{searchParams:Promise<{q?:string;message?:string}>}){
  const [{client,role},query]=await Promise.all([requirePlatformAdmin(),searchParams]);const search=(query.q??'').trim();
  const {data,error}=await client.rpc('platform_search_users',{p_query:search||null,p_limit:100});if(error)throw new Error('Unable to search platform accounts.');
  const users=(data??[]) as PlatformUser[];
  return <>
    <section className="admin-page-heading"><div><span className="admin-eyebrow">IDENTITY & ACCESS</span><h1>People behind <em>the platform.</em></h1><p>Verified account state, platform access and real organization memberships.</p></div><span className="admin-count-stamp">{users.length} ACCOUNTS</span></section>
    {query.message&&<div className="admin-toast" role="status">{query.message}</div>}
    <section className="admin-panel"><form className="admin-filter-bar" method="get"><label><span className="sr-only">Search accounts by email or name</span><span>⌕</span><input name="q" defaultValue={search} placeholder="Search email or display name"/><button type="submit">Search users</button></label><span>Account data is read through a privileged, allowlisted projection.</span></form>
      {users.length?<div className="platform-user-list">{users.map((user)=> <article className="platform-user-row" key={user.user_id}><span className="user-row-avatar">{(user.display_name?.[0]??user.email?.[0]??'?').toUpperCase()}</span><div className="platform-user-main"><div className="platform-user-identity"><strong>{user.display_name||user.email}</strong><span className={`admin-state ${user.account_status}`}><i/>{user.account_status}</span>{user.platform_role&&<span className="role-label platform-role-label">{user.platform_role}</span>}</div><small>{user.email} · {user.email_verified?'email verified':'email unverified'} · joined {new Date(user.created_at).toLocaleDateString()}</small><div className="user-memberships">{user.memberships.length?user.memberships.slice(0,3).map((membership)=><span key={membership.organization_id}>{membership.organization_name} <i>{membership.role}</i></span>):<span className="no-membership">No business memberships</span>}{user.memberships.length>3&&<span>+{user.memberships.length-3} more</span>}</div><small className="tenant-id">{user.user_id}</small></div><div className="user-row-control">{role==='SUPER_ADMIN'&&<AdminStatusAction action={setPlatformUserStatus} fieldName="user_id" entityId={user.user_id} currentStatus={user.account_status} entityLabel={user.email}/>}</div></article>)}</div>:<div className="admin-empty-state"><span>♙</span><h2>No accounts match.</h2><p>Search uses email and the optional profile display name.</p></div>}
    </section><div className="admin-security-note"><span>◈</span><p>User suspension blocks VENDORA authorization and tenant reads/writes through RLS. It does not revoke the Supabase Auth session itself; session revocation requires a separately reviewed server-side Auth Admin integration and is not claimed here.</p></div>
  </>;
}
