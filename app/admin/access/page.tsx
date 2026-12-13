export const dynamic='force-dynamic';
import {requirePlatformAdmin} from '@/lib/platform-admin';
import {setPlatformAdminAccess} from '@/app/admin/actions';
import {PlatformRoleAction} from '../AdminStatusAction';

type PlatformUser={user_id:string;email:string;display_name:string|null;email_verified:boolean;account_status:string;platform_role:string|null;memberships:Array<{organization_id:string;organization_name:string;role:string}>};
export default async function AdminAccess({searchParams}:{searchParams:Promise<{q?:string;message?:string}>}){
  const [{client,role},query]=await Promise.all([requirePlatformAdmin(),searchParams]);
  const search=(query.q??'').trim();
  const {data,error}=await client.rpc('platform_search_users',{p_query:search||null,p_limit:100});if(error)throw new Error('Unable to load platform access directory.');
  const users=((data??[]) as PlatformUser[]).filter((user)=>user.platform_role||search);
  const activeAdmins=users.filter((user)=>user.platform_role&&user.account_status==='active');
  return <>
    <section className="admin-page-heading"><div><span className="admin-eyebrow">PLATFORM PRIVILEGES</span><h1>Access, <em>by design.</em></h1><p>Platform-level roles are separate from merchant memberships. No business is assigned to a SUPER_ADMIN.</p></div><span className="no-tenant-chip">SUPER_ADMIN · BUSINESS ID NULL</span></section>
    {query.message&&<div className="admin-toast" role="status">{query.message}</div>}
    <section className="admin-panel access-explainer"><div className="access-shield">◈</div><div><span className="admin-eyebrow">HIGH-TRUST ACCESS</span><h2>Separate control plane. Separate authorization.</h2><p>Admin access is stored in the platform role registry, checked by server routes and database RPCs, and never inherited from an organization owner/admin role. Tenant creation is not part of this workflow.</p><div className="access-counts"><span><strong>{activeAdmins.length}</strong><small>matching active admins</small></span><span><strong>NULL</strong><small>SUPER_ADMIN business ID</small></span></div></div></section>
    <section className="admin-panel"><div className="admin-panel-heading"><div><span className="admin-eyebrow">PRIVILEGED ACCOUNTS</span><h2>Platform administrators</h2><p>Search a verified account by email to grant or remove platform access.</p></div></div><form className="admin-filter-bar" method="get"><label><span className="sr-only">Search verified account by email</span><span>⌕</span><input name="q" defaultValue={search} placeholder="Enter the exact account email"/><button type="submit">Find account</button></label><span>Only verified accounts can receive admin roles.</span></form>
      <div className="platform-user-list">{users.map((user)=><article className="platform-user-row" key={user.user_id}><span className="user-row-avatar">{(user.display_name?.[0]??user.email?.[0]??'?').toUpperCase()}</span><div className="platform-user-main"><div className="platform-user-identity"><strong>{user.display_name||user.email}</strong><span className={`admin-state ${user.account_status}`}><i/>{user.account_status}</span>{user.platform_role&&<span className="role-label platform-role-label">{user.platform_role}</span>}</div><small>{user.email} · {user.email_verified?'email verified':'email unverified'}</small><small className="tenant-id">{user.user_id}</small></div>{role==='SUPER_ADMIN'&&user.user_id!==undefined&&<div className="user-row-control">{user.email_verified&&user.account_status==='active'?<PlatformRoleAction action={setPlatformAdminAccess} userId={user.user_id} currentRole={user.platform_role}/>:<span className="restricted-control">VERIFIED ACTIVE USER REQUIRED</span>}</div>}</article>)}{!users.length&&<div className="admin-empty-inline"><span>◈</span><div><strong>{search?'No verified account found.':'No platform administrator records.'}</strong><small>{search?'Check the exact account email and confirm the user has verified their email.':'Platform roles must be provisioned by a trusted database operator before the console can be used.'}</small></div></div>}</div>
    </section>
    {role!=='SUPER_ADMIN'&&<div className="admin-security-note"><span>◈</span><p>Your role can review the control plane but cannot grant or remove administrator privileges.</p></div>}
  </>;
}
