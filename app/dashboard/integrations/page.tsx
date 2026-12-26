export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../DashboardShell';
import { FlashMessages, EmptyState } from '../WorkspacePrimitives';
import { IntegrationManager, type Integration, type IntegrationEvent } from './IntegrationManager';

type Search = { message?: string; saved?: string };
type Payload = { integrations?: Integration[]; events?: IntegrationEvent[] };

export default async function IntegrationsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const [{ client, organizationId, organizationName, user, role }, query] = await Promise.all([requireMerchant(), searchParams]);
  const canManage = role === 'owner' || role === 'admin';
  const { data, error } = await client.rpc('merchant_list_integrations', { p_organization_id: organizationId });
  if (error) throw new Error('Unable to load integration records.');
  const payload = (data ?? {}) as Payload;
  const integrations = Array.isArray(payload.integrations) ? payload.integrations : [];
  const events = Array.isArray(payload.events) ? payload.events : [];

  return <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Integrations">
    <section className="page-intro"><div><span className="eyebrow-label">MERCHANT INTEGRATIONS <i /></span><h1>Integrations, <em>in view.</em></h1><p>Configure HTTPS receivers with encrypted credentials, explicit test results and a clear event history.</p></div><div className="intro-actions"><Link className="button-secondary" href="/dashboard/payments">Payment providers ↗</Link></div></section>
    <FlashMessages message={query.message} saved={query.saved} />
    <section className="domain-honesty-banner"><span>↗</span><div><strong>No connection is inferred from a form.</strong><p>A test sends a generic event without credentials and verifies only HTTPS reachability. It never proves authenticated delivery. Payment provider credentials remain in the Payments module and are never reused here.</p></div></section>
    <IntegrationManager integrations={integrations} events={events} canManage={canManage} />
    {!canManage && <EmptyState icon="integrations" title="Read-only integration access" description="Your staff role can inspect curated status metadata. Owners and admins manage endpoints and credentials." />}
  </DashboardShell>;
}
