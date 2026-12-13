export const dynamic = 'force-dynamic';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../../DashboardShell';
import { StoreForm } from '../StoreForm';
import { PublicationControl } from '../PublicationControl';

export default async function StoreEditor({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ message?: string; saved?: string; published?: string }> }) {
  const [{ id }, query, merchant] = await Promise.all([params, searchParams, requireMerchant()]);
  const { data: store, error } = await merchant.client.from('stores').select('*').eq('id', id).eq('organization_id', merchant.organizationId).maybeSingle();
  if (error) throw new Error('Unable to load store.');
  if (!store) notFound();
  const canManage = merchant.role === 'owner' || merchant.role === 'admin';
  return <DashboardShell organizationName={merchant.organizationName} userEmail={merchant.user.email ?? undefined} pageTitle="Store builder">
    <div className="builder-breadcrumbs"><Link href="/dashboard/stores">Store builder</Link><span>/</span><strong>{store.name}</strong><span className={`store-status ${store.status}`}><i/>{store.status}</span></div>
    {query.message && <div className="status-toast" role="status"><span>!</span>{query.message}</div>}{query.saved && <div className="status-toast success-toast" role="status"><span>✓</span>Your draft is saved. Preview it before publishing.</div>}{query.published && <div className="status-toast success-toast" role="status"><span>✓</span>Your store is now {query.published === '1' ? 'published' : 'unpublished'}.</div>}
    <section className="page-intro editor-page-intro"><div><span className="eyebrow-label">STOREFRONT WORKSPACE <i /></span><h1>{store.name}<span className="title-slug">vendora.store/s/{store.slug}</span></h1><p>Craft the details. Preview as you go. Publish only when you love it.</p></div><div className="intro-actions"><Link className="button-secondary" href={`/store-preview/${store.slug}`}>{store.status === 'published' ? 'Preview storefront' : 'Preview draft'} <span>◉</span></Link>{store.status === 'published' && <Link className="button-primary" href={`/s/${store.slug}`} target="_blank">Open live store <span>↗</span></Link>}</div></section>
    {canManage ? <>
      <div className={`editor-mode-strip ${store.status === 'published' ? 'live-edit-mode' : ''}`}><span className="mode-dot"/><span><strong>{store.status === 'published' ? 'Live storefront' : 'Private draft'}</strong><small>{store.status === 'published' ? 'Saved changes will update your public storefront immediately.' : 'Your changes remain private until you publish.'}</small></span><span className="mode-saved">{store.status === 'published' ? 'LIVE NOW' : 'PRIVATE DRAFT'}</span></div>
      <StoreForm store={store}/>
      <section className="publish-dock"><div className="publish-dock-icon">{store.status === 'published' ? '✓' : '↗'}</div><div><span className="eyebrow-label">{store.status === 'published' ? 'STOREFRONT STATUS' : 'READY WHEN YOU ARE'}</span><strong>{store.status === 'published' ? 'Your storefront is live.' : 'A world of your own, one click away.'}</strong><small>{store.status === 'published' ? 'Anyone with your store address can visit. Unpublish whenever you need.' : 'Your preview stays private. Publish when you’re confident in the experience.'}</small></div><div className="publish-dock-action">{canManage && <PublicationControl storeId={store.id} slug={store.slug} published={store.status === 'published'}/>}</div></section>
    </> : <div className="permission-note">Your workspace role can view this store. Ask an owner or admin to make changes.</div>}
  </DashboardShell>;
}
