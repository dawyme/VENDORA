export const dynamic = 'force-dynamic';
import Link from 'next/link';
import { signOut } from '@/app/actions';
import { requireMerchant } from '@/lib/merchant';

export default async function Dashboard() {
  const { client, user, organizationName } = await requireMerchant();
  const [{ data: stores, error: storesError }, { count: productsCount, error: productsError }] = await Promise.all([
    client.from('stores').select('id,name,slug,status,updated_at').order('created_at', { ascending: false }).limit(6),
    client.from('merchant_products').select('id', { count: 'exact', head: true }),
  ]);
  if (storesError || productsError) throw new Error('Unable to load your business overview.');
  const publishedCount = stores?.filter((store) => store.status === 'published').length ?? 0;
  return <div className="dash-layout">
    <aside className="dash-sidebar">
      <Link className="dash-brand" href="/dashboard"><span className="brand-mark">V</span> VENDORA</Link>
      <div className="workspace-label">WORKSPACE</div>
      <nav className="dash-nav" aria-label="Merchant navigation">
        <Link className="active" href="/dashboard"><span>◫</span> Overview</Link>
        <Link href="/dashboard/stores"><span>▧</span> Stores</Link>
        <a className="disabled" aria-disabled="true"><span>◇</span> Products <small>Next</small></a>
        <a className="disabled" aria-disabled="true"><span>▤</span> Orders <small>Next</small></a>
        <a className="disabled" aria-disabled="true"><span>♙</span> Customers <small>Next</small></a>
        <a className="disabled" aria-disabled="true"><span>▦</span> Inventory <small>Next</small></a>
        <Link href="/dashboard/suppliers"><span>↗</span> Suppliers</Link>
        <a className="disabled" aria-disabled="true"><span>✳</span> Marketing <small>Next</small></a>
      </nav>
      <div className="sidebar-bottom"><div className="avatar">{organizationName.slice(0, 1).toUpperCase()}</div><div className="account-info"><strong>{organizationName}</strong><span>{user.email}</span></div><form action={signOut}><button aria-label="Sign out">↗</button></form></div>
    </aside>
    <main className="dash-main">
      <header className="dash-topbar"><div><span className="eyebrow muted">MERCHANT WORKSPACE</span><div className="breadcrumbs">{organizationName} <span>/</span> Overview</div></div><span className="account-chip">{user.email}</span></header>
      <section className="dash-content">
        <div className="welcome-row"><div><div className="eyebrow muted">YOUR BUSINESS</div><h1>Good things grow here.</h1><p>Here’s the current pulse of {organizationName}.</p></div><Link className="dash-primary" href="/dashboard/stores">Build a store <span>↗</span></Link></div>
        <div className="metric-grid">
          <article className="metric-card"><span>STORE STATUS</span><strong>{stores?.length ? `${publishedCount} live` : 'Not set up'}</strong><small>{stores?.length ? `${stores.length} store${stores.length === 1 ? '' : 's'} in your workspace` : 'Create your first independent store'}</small><i>◫</i></article>
          <article className="metric-card"><span>PRODUCTS</span><strong>{productsCount ?? 0}</strong><small>Products in your catalog</small><i>◇</i></article>
          <article className="metric-card"><span>SALES</span><strong>—</strong><small>Sales reporting will appear when orders are available</small><i>↗</i></article>
          <article className="metric-card"><span>ORDERS</span><strong>—</strong><small>No order history is connected yet</small><i>▤</i></article>
        </div>
        <div className="dashboard-grid">
          <section className="dash-panel store-panel"><div className="panel-heading"><div><span className="eyebrow muted">YOUR STORES</span><h2>Independent by design</h2></div><Link href="/dashboard/stores">Manage stores ↗</Link></div>
            {stores?.length ? <div className="store-list">{stores.map((store) => <Link className="store-row" href={`/dashboard/stores/${store.id}`} key={store.id}><span className="store-glyph">V</span><span className="store-details"><strong>{store.name}</strong><small>vendora.store/s/{store.slug}</small></span><span className={`status-pill ${store.status}`}>{store.status}</span><span>↗</span></Link>)}</div> : <div className="empty-state"><span className="empty-art">✳</span><h3>Your first storefront starts here.</h3><p>Choose a look, shape your homepage and publish when you’re ready.</p><Link className="dash-secondary" href="/dashboard/stores">Create a store <span>↗</span></Link></div>}
          </section>
          <section className="dash-panel activity-panel"><div className="panel-heading"><div><span className="eyebrow muted">BUSINESS PULSE</span><h2>Room to grow</h2></div><span className="live-dot">●</span></div><div className="activity-empty"><div className="pulse-ring">✳</div><p>Sales, customer and inventory activity will show here as those commerce systems come online.</p><span>Nothing to report yet</span></div></section>
        </div>
        <div className="dashboard-footnote"><span>✳</span><p>Numbers shown here come from your workspace. Sales and order totals stay blank until real transaction data is available.</p></div>
      </section>
    </main>
  </div>;
}
