export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../DashboardShell';
import { FlashMessages, EmptyState } from '../WorkspacePrimitives';
import { TeamManager, type TeamInvitation, type TeamMember } from './TeamManager';

type Search = { message?: string; saved?: string };
type TeamPayload = { members?: TeamMember[]; invitations?: TeamInvitation[] };

export default async function TeamPage({ searchParams }: { searchParams: Promise<Search> }) {
  const [{ client, organizationId, organizationName, user, role }, query] = await Promise.all([requireMerchant(), searchParams]);
  const canManage = role === 'owner' || role === 'admin';
  const { data, error } = canManage ? await client.rpc('merchant_list_team', { p_organization_id: organizationId }) : { data: null, error: null };
  if (error) throw new Error('Unable to load workspace team records.');
  const payload = (data ?? {}) as TeamPayload;
  const members = Array.isArray(payload.members) ? payload.members : [];
  const invitations = Array.isArray(payload.invitations) ? payload.invitations : [];

  return <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Team">
    <section className="page-intro"><div><span className="eyebrow-label">WORKSPACE ACCESS <i /></span><h1>Your team, <em>in control.</em></h1><p>Invite verified teammates, assign roles and keep ownership protected. Every permission is enforced again by the database.</p></div><div className="intro-actions"><Link className="button-secondary" href="/dashboard/settings">Workspace settings ↗</Link></div></section>
    <FlashMessages message={query.message} saved={query.saved} />
    {!canManage ? <section className="surface-card commerce-panel"><EmptyState icon="team" title="Team management is restricted." description="Your staff role can use the workspace, but only an owner or admin can view invitations or change access." action={<Link className="button-secondary" href="/dashboard">Back to overview ↗</Link>} /></section> : <TeamManager members={members} invitations={invitations} canManage />}
  </DashboardShell>;
}
