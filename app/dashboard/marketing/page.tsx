export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../DashboardShell';
import { FlashMessages, EmptyState, formatDateTime, inputDateTimeValue } from '../WorkspacePrimitives';
import { deleteCampaignAction, saveCampaignAction, setCampaignStatusAction } from '../growth-actions';

type Store = { id: string; name: string };
type Promotion = { id: string; name: string; code: string | null; automatic: boolean };
type Campaign = { id: string; store_id: string; name: string; channel: string; status: string; starts_at: string; ends_at: string; audience: Record<string, unknown>; promotion_id: string | null; notes: string };
type Search = { q?: string; channel?: string; status?: string; store?: string; message?: string; saved?: string };

function defaultSchedule() {
  const start = new Date();
  const end = new Date(start.getTime() + 7 * 86400000);
  return { start: inputDateTimeValue(start.toISOString()), end: inputDateTimeValue(end.toISOString()) };
}

function CampaignForm({ stores, promotions, campaign }: { stores: Store[]; promotions: Promotion[]; campaign?: Campaign }) {
  const schedule = defaultSchedule();
  return <form action={saveCampaignAction} className="phase4-form-grid workspace-form-grid">
    {campaign && <input type="hidden" name="campaign_id" value={campaign.id} />}
    <label>Store<select name="store_id" required defaultValue={campaign?.store_id ?? stores[0]?.id}>{stores.map((store) => <option value={store.id} key={store.id}>{store.name}</option>)}</select></label>
    <label>Campaign name<input name="name" required maxLength={120} defaultValue={campaign?.name ?? ''} placeholder="Spring launch" /></label>
    <label>Channel<select name="channel" required defaultValue={campaign?.channel ?? 'email'}><option value="email">Email</option><option value="social">Social</option><option value="on_site">On-site</option><option value="partner">Partner</option><option value="other">Other</option></select></label>
    <label>Status<select name="status" defaultValue={campaign?.status ?? 'draft'}><option value="draft">Draft</option><option value="scheduled">Scheduled</option><option value="active">Active</option><option value="paused">Paused</option><option value="completed">Completed</option></select></label>
    <label>Starts<input name="starts_at" type="datetime-local" required defaultValue={inputDateTimeValue(campaign?.starts_at) || schedule.start} /></label><label>Ends<input name="ends_at" type="datetime-local" required defaultValue={inputDateTimeValue(campaign?.ends_at) || schedule.end} /></label>
    <label>Linked promotion<select name="promotion_id" defaultValue={campaign?.promotion_id ?? ''}><option value="">No promotion</option>{promotions.map((promotion) => <option value={promotion.id} key={promotion.id}>{promotion.name}{promotion.code ? ` · ${promotion.code}` : ' · automatic'}</option>)}</select></label>
    <label className="phase4-wide">Audience rules <small>(JSON object; optional)</small><textarea name="audience" rows={3} defaultValue={campaign?.audience && Object.keys(campaign.audience).length ? JSON.stringify(campaign.audience, null, 2) : ''} placeholder={'{"emailDomains":["example.com"]}'} /></label>
    <label className="phase4-wide">Internal notes<textarea name="notes" rows={3} maxLength={1000} defaultValue={campaign?.notes ?? ''} placeholder="Audience, creative or sending notes. Do not store passwords or secrets here." /></label>
    <button className="button-primary" type="submit">{campaign ? 'Save campaign' : 'Create campaign'} <span>↗</span></button>
  </form>;
}

export default async function MarketingPage({ searchParams }: { searchParams: Promise<Search> }) {
  const [{ client, organizationName, user, role }, params] = await Promise.all([requireMerchant(), searchParams]);
  const canManage = role === 'owner' || role === 'admin';
  const q = (params.q ?? '').trim().slice(0, 100);
  const status = ['draft', 'scheduled', 'active', 'paused', 'completed'].includes(params.status ?? '') ? params.status! : '';
  const channel = (params.channel ?? '').trim().slice(0, 40);
  const [storesResult, campaignsResult, promotionsResult] = await Promise.all([
    client.from('stores').select('id,name').order('name'),
    client.from('marketing_campaigns').select('id,store_id,name,channel,status,starts_at,ends_at,audience,promotion_id,notes').order('created_at', { ascending: false }),
    client.from('promotions').select('id,name,code,automatic').order('name'),
  ]);
  if (storesResult.error || campaignsResult.error || promotionsResult.error) throw new Error('Unable to load marketing campaigns.');
  const stores = (storesResult.data ?? []) as Store[];
  const storeMap = new Map(stores.map((store) => [store.id, store]));
  const promotions = (promotionsResult.data ?? []) as Promotion[];
  let campaigns = (campaignsResult.data ?? []) as Campaign[];
  if (q) campaigns = campaigns.filter((campaign) => `${campaign.name} ${campaign.channel} ${campaign.notes}`.toLowerCase().includes(q.toLowerCase()));
  if (status) campaigns = campaigns.filter((campaign) => campaign.status === status);
  if (channel) campaigns = campaigns.filter((campaign) => campaign.channel.toLowerCase() === channel.toLowerCase());
  if (params.store) campaigns = campaigns.filter((campaign) => campaign.store_id === params.store);
  const channels = [...new Set(((campaignsResult.data ?? []) as Campaign[]).map((campaign) => campaign.channel))].sort();

  return <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Marketing">
    <section className="page-intro"><div><span className="eyebrow-label">CAMPAIGN WORKSPACE <i /></span><h1>Marketing, <em>made measurable.</em></h1><p>Plan campaigns, connect real promotions and record their schedules. No invented sends or engagement metrics.</p></div><div className="intro-actions"><span className="store-count-pill"><b>{campaigns.length}</b> campaigns</span></div></section>
    <FlashMessages message={params.message} saved={params.saved} />
    <section className="domain-honesty-banner"><span>↗</span><div><strong>Campaign records are not an email service.</strong><p>This module tracks your campaign plan and links it to a real promotion. It does not claim to send email, publish social posts or report engagement. Connect an integration if you want to use one.</p></div></section>
    {canManage && <section id="new-campaign" className="surface-card commerce-panel workspace-create-panel"><div className="surface-heading"><div><span className="eyebrow-label">NEW CAMPAIGN</span><h2>Plan a campaign</h2></div><span className="quiet-badge">DRAFT BY DEFAULT</span></div>{stores.length ? <CampaignForm stores={stores} promotions={promotions} /> : <EmptyState title="Create a storefront first" description="Campaigns are attached to a store." action={<Link className="button-primary" href="/dashboard/stores#new-store">Create a store ↗</Link>} />}</section>}
    <section className="surface-card commerce-panel" style={{ marginTop: 16 }}><div className="surface-heading"><div><span className="eyebrow-label">YOUR CAMPAIGNS</span><h2>Campaign library</h2></div><span className="quiet-badge">{canManage ? 'OWNER / ADMIN' : 'READ ONLY'}</span></div>
      <form className="commerce-filter-bar" method="get"><label>Search<input type="search" name="q" defaultValue={q} placeholder="Name, channel or notes" /></label><label>Channel<select name="channel" defaultValue={channel}><option value="">All channels</option>{channels.map((entry) => <option value={entry} key={entry}>{entry}</option>)}</select></label><label>Status<select name="status" defaultValue={status}><option value="">All statuses</option><option value="draft">Draft</option><option value="scheduled">Scheduled</option><option value="active">Active</option><option value="paused">Paused</option><option value="completed">Completed</option></select></label><label>Store<select name="store" defaultValue={params.store ?? ''}><option value="">All stores</option>{stores.map((store) => <option value={store.id} key={store.id}>{store.name}</option>)}</select></label><button className="button-secondary" type="submit">Apply filters</button></form>
      {campaigns.length === 0 ? <EmptyState icon="marketing" title={q || status || channel || params.store ? 'No campaigns match these filters.' : 'No campaigns yet.'} description={q || status || channel || params.store ? 'Try a broader search or clear a filter.' : 'Plan your first campaign and link a real promotion.'} action={canManage && stores.length ? <a className="button-primary" href="#new-campaign">Create a campaign ↗</a> : undefined} /> : <div className="workspace-promotion-grid">{campaigns.map((campaign) => <article className="workspace-promotion-card" key={campaign.id}><div className="workspace-page-card-head"><div><span className="eyebrow-label">{storeMap.get(campaign.store_id)?.name ?? 'Store'} · {campaign.channel}</span><h2>{campaign.name}</h2></div><span className={`phase4-tag ${campaign.status === 'active' ? 'succeeded' : campaign.status === 'completed' ? 'neutral' : 'pending'}`}>{campaign.status}</span></div><div className="commerce-kv"><div><small>Schedule</small><span>{formatDateTime(campaign.starts_at)} → {formatDateTime(campaign.ends_at)}</span></div><div><small>Promotion</small><span>{promotions.find((promotion) => promotion.id === campaign.promotion_id)?.name ?? 'None linked'}</span></div><div className="phase4-wide"><small>Audience / notes</small><span>{campaign.notes || JSON.stringify(campaign.audience ?? {})}</span></div></div>{canManage && <><details className="phase4-details"><summary>Edit campaign</summary><CampaignForm stores={stores} promotions={promotions} campaign={campaign} /></details><div className="phase4-inline-form workspace-card-actions"><form action={setCampaignStatusAction}><input type="hidden" name="campaign_id" value={campaign.id} /><input type="hidden" name="status" value={campaign.status === 'active' ? 'paused' : 'active'} /><button className="button-secondary" type="submit">{campaign.status === 'active' ? 'Pause' : 'Activate'}</button></form><form action={deleteCampaignAction}><input type="hidden" name="campaign_id" value={campaign.id} /><button className="button-outline-danger" type="submit">Delete</button></form></div></>}</article>)}</div>}
    </section>
  </DashboardShell>;
}
