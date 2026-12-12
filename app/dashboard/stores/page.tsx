export const dynamic = 'force-dynamic';
import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { StoreForm } from './StoreForm';
export default async function StoresPage({ searchParams }: { searchParams: Promise<{ message?: string }> }) {
  const { client, organizationName, role } = await requireMerchant();
  const { data: stores, error } = await client.from('stores').select('id,name,slug,status,updated_at').order('created_at', { ascending: false });
  if (error) throw new Error('Unable to load stores.');
  const { message } = await searchParams;
  const canManage = role === 'owner' || role === 'admin';
  return <div className="dash-layout"><aside className="dash-sidebar"><Link className="dash-brand" href="/dashboard"><span className="brand-mark">V</span> VENDORA</Link><div className="workspace-label">WORKSPACE</div><nav className="dash-nav"><Link href="/dashboard">◫ &nbsp; Overview</Link><Link className="active" href="/dashboard/stores">▧ &nbsp; Stores</Link><Link href="/dashboard/suppliers">↗ &nbsp; Suppliers</Link></nav><div className="sidebar-bottom"><div className="avatar">{organizationName.slice(0,1)}</div><div className="account-info"><strong>{organizationName}</strong><span>Merchant workspace</span></div></div></aside>
    <main className="dash-main"><header className="dash-topbar"><div><span className="eyebrow muted">WORKSPACE</span><div className="breadcrumbs"><Link href="/dashboard">Overview</Link> <span>/</span> Stores</div></div><span className="account-chip">{stores?.length ?? 0} stores</span></header><section className="dash-content store-page-content"><div className="welcome-row"><div><div className="eyebrow muted">INDEPENDENT STOREFRONTS</div><h1>Your stores, your rules.</h1><p>Build a distinct home for every side of your business.</p></div><span className="tiny-spark">✳</span></div>
      {message && <p className="inline-message" role="status">{message}</p>}
      <div className="stores-grid">{stores?.map((store) => <article className="store-card" key={store.id}><div className={`store-card-cover cover-${store.status}`}><span className="cover-mark">V</span><span className={`status-pill ${store.status}`}>{store.status}</span><span className="cover-domain">vendora.store/s/{store.slug}</span></div><div className="store-card-body"><div><h2>{store.name}</h2><p>Updated {new Date(store.updated_at).toLocaleDateString()}</p></div><div className="store-card-actions"><Link href={`/dashboard/stores/${store.id}`} className="dash-secondary">Customize <span>↗</span></Link>{store.status === 'published' && <Link href={`/s/${store.slug}`} className="quiet-link">View store</Link>}</div></div></article>)}</div>
      {canManage ? <section className="dash-panel create-store-panel"><div className="panel-heading"><div><span className="eyebrow muted">NEW STOREFRONT</span><h2>Start with a strong foundation</h2></div><span className="step-count">01 — 03</span></div><p className="panel-intro">Create a draft. Refine your storefront, preview it privately and publish when you are ready.</p><StoreForm /></section> : <div className="permission-note">Your workspace role can view stores. Ask an owner or admin to create or edit one.</div>}
    </section></main></div>;
}
