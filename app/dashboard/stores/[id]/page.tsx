export const dynamic = 'force-dynamic';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../../DashboardShell';
import { StoreForm } from '../StoreForm';
import { PublicationControl } from '../PublicationControl';
import { ThemeManager } from '../ThemeManager';
import { publishStoreChanges } from '../theme-actions';
import { listThemes } from '@/lib/themes/catalog.mjs';
import type { ThemeManifest, ThemeSettings } from '@/lib/themes/catalog.mjs';

type MerchantTheme = ThemeManifest & { access_tier?: 'free' | 'premium' };

export default async function StoreEditor({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ message?: string; saved?: string; published?: string; theme_saved?: string; theme_published?: string; theme_rolled_back?: string }> }) {
  const [{ id }, query, merchant] = await Promise.all([params, searchParams, requireMerchant()]);
  const { data: store, error } = await merchant.client.from('stores').select('*').eq('id', id).eq('organization_id', merchant.organizationId).maybeSingle();
  if (error) throw new Error('Unable to load store.');
  if (!store) notFound();
  const canManage = merchant.role === 'owner' || merchant.role === 'admin';
  let draft = null as null | { theme_id: string; version: string; settings: ThemeSettings; status: 'draft' | 'published'; updated_at?: string };
  let history: Array<{ id: string; action: 'published' | 'rolled_back'; theme_id: string | null; version: string | null; created_at: string }> = [];
  let themes: MerchantTheme[] = listThemes();
  const { data: detailDraft, error: detailError } = await merchant.client.from('store_change_drafts').select('name,slug,description,logo_url,seo_title,seo_description').eq('store_id', store.id).eq('organization_id', merchant.organizationId).maybeSingle();
  if (detailError && !['42P01', 'PGRST205'].includes(detailError.code ?? '')) throw new Error('Unable to load your saved changes.');
  if (canManage) {
    const [draftResult, historyResult, catalogResult] = await Promise.all([
      merchant.client.from('merchant_theme_drafts').select('theme_id,version,settings,status,updated_at').eq('store_id', store.id).eq('organization_id', merchant.organizationId).maybeSingle(),
      merchant.client.from('merchant_theme_history').select('id,action,theme_id,version,created_at').eq('store_id', store.id).eq('organization_id', merchant.organizationId).order('created_at', { ascending: false }).limit(6),
      merchant.client.rpc('get_published_theme_catalog'),
    ]);
    const missingSchema = (error: { code?: string } | null) => !error || ['42P01', 'PGRST202', '42883'].includes(error.code ?? '');
    if (!missingSchema(draftResult.error) || !missingSchema(historyResult.error)) throw new Error('Unable to load the theme workspace.');
    draft = draftResult.data as typeof draft;
    history = (historyResult.data ?? []) as typeof history;
    if (!catalogResult.error) {
      const data = catalogResult.data;
      const rows = (Array.isArray(data) ? data : data && typeof data === 'object' && Array.isArray((data as { themes?: unknown }).themes) ? (data as { themes: Array<{ manifest: ThemeManifest; access_tier?: 'free' | 'premium' }> }).themes : null) as Array<{ manifest: ThemeManifest; access_tier?: 'free' | 'premium' }> | null;
      if (rows) themes = rows.filter((row) => row.manifest && typeof row.manifest === 'object').map((row) => ({ ...row.manifest, access_tier: row.access_tier === 'premium' ? 'premium' : 'free' }));
    }
  }
  const { data: productRows } = await merchant.client.from('merchant_products').select('slug,name,description,price_minor,compare_at_price_minor,currency').eq('store_id', store.id).eq('organization_id', merchant.organizationId).eq('status', 'published').limit(8);
  const previewProducts = (productRows ?? []).map((product) => ({ ...product, description: product.description ?? '', currency: product.currency ?? 'USD', primary_image_id: null, images: [], variants: [] }));
  const merged = { ...store, ...(detailDraft ?? {}) };
  const previewStore = { name: merged.name, slug: merged.slug, description: merged.description ?? '', logo_url: merged.logo_url ?? null };
  return <DashboardShell organizationName={merchant.organizationName} userEmail={merchant.user.email ?? undefined} pageTitle="Store builder">
    <div className="builder-breadcrumbs"><Link href="/dashboard/stores">Store builder</Link><span>/</span><strong>{store.name}</strong><span className={`store-status ${store.status}`}><i/>{store.status}</span></div>
    {query.message && <div className="status-toast" role="status"><span>!</span>{query.message}</div>}{query.saved && <div className="status-toast success-toast" role="status"><span>✓</span>Your draft is saved. Publish changes when you’re ready.</div>}{query.published && <div className="status-toast success-toast" role="status"><span>✓</span>Your store is now {query.published === '1' ? 'published' : 'unpublished'}.</div>}{query.theme_saved && <div className="status-toast success-toast" role="status"><span>✓</span>Theme draft saved privately. Preview it before publishing.</div>}{query.theme_published && <div className="status-toast success-toast" role="status"><span>✓</span>Your changes are published.</div>}{query.theme_rolled_back && <div className="status-toast success-toast" role="status"><span>✓</span>Previous theme restored.</div>}
    <section className="page-intro editor-page-intro"><div><span className="eyebrow-label">STOREFRONT WORKSPACE <i /></span><h1>{store.name}<span className="title-slug">vendora.store/s/{store.slug}</span></h1><p>Craft the details. Preview as you go. Publish only when you love it.</p></div><div className="intro-actions"><Link className="button-secondary" href={`/store-preview/${store.slug}`}>{store.status === 'published' ? 'Preview storefront' : 'Preview draft'} <span>◉</span></Link>{store.status === 'published' && <Link className="button-primary" href={`/s/${store.slug}`} target="_blank">Open live store <span>↗</span></Link>}</div></section>
    {canManage ? <>
      <div className={`editor-mode-strip ${store.status === 'published' ? 'live-edit-mode' : ''}`}><span className="mode-dot"/><span><strong>{store.status === 'published' ? 'Live storefront' : 'Private draft'}</strong><small>{store.status === 'published' ? 'Saved changes stay private until you publish them.' : 'Your changes remain private until you publish.'}</small></span><span className="mode-saved">{store.status === 'published' ? 'LIVE NOW' : 'PRIVATE DRAFT'}</span></div>
      <ThemeManager previewStore={previewStore} previewProducts={previewProducts} storeId={store.id} slug={store.slug} themes={themes} currentThemeId={store.theme_id} currentVersion={store.theme_version} currentSettings={store.theme_settings as ThemeSettings | undefined} draft={draft} history={history}/>
      <StoreForm store={{ ...store, ...(detailDraft ?? {}) }}/>
      <section className="publish-dock"><div className="publish-dock-icon">↗</div><div><span className="eyebrow-label">YOUR CHANGES</span><strong>{detailDraft || draft?.status === 'draft' ? 'You have unpublished changes.' : 'Everything saved is published.'}</strong><small>Publishes your saved store details and theme together. Save drafts first.</small></div><div className="publish-dock-action"><form action={publishStoreChanges}><input type="hidden" name="store_id" value={store.id}/><input type="hidden" name="slug" value={store.slug}/><button className="button-primary" disabled={!detailDraft && draft?.status !== 'draft'}>Publish changes <span>↗</span></button></form></div></section>
      <section className="publish-dock"><div className="publish-dock-icon">{store.status === 'published' ? '✓' : '↗'}</div><div><span className="eyebrow-label">{store.status === 'published' ? 'STOREFRONT STATUS' : 'READY WHEN YOU ARE'}</span><strong>{store.status === 'published' ? 'Your storefront is live.' : 'A world of your own, one click away.'}</strong><small>{store.status === 'published' ? 'Anyone with your store address can visit. Unpublish whenever you need.' : 'Your preview stays private. Publish when you’re confident in the experience.'}</small></div><div className="publish-dock-action">{canManage && <PublicationControl storeId={store.id} slug={store.slug} published={store.status === 'published'}/>}</div></section>
    </> : <div className="permission-note">Your workspace role can view this store. Ask an owner or admin to make changes.</div>}
  </DashboardShell>;
}
