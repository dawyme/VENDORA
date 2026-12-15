export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../../DashboardShell';
import { saveProductAction } from '../../commerce-actions';

export default async function NewProductPage({ searchParams }: { searchParams: Promise<{ message?: string }> }) {
  const [{ client, organizationName, user, role }, query] = await Promise.all([requireMerchant(), searchParams]);
  if (role !== 'owner' && role !== 'admin') {
    return (
      <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="New product">
        <div className="permission-note">Your workspace role has read-only catalog access. Ask an owner or admin to create products.</div>
        <Link className="inline-action" href="/dashboard/products">← Back to products</Link>
      </DashboardShell>
    );
  }

  const { data: stores, error } = await client.from('stores').select('id, name, slug, status').order('created_at', { ascending: false });
  if (error) throw new Error('Unable to load stores.');

  return (
    <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="New product">
      <div className="builder-breadcrumbs">
        <Link href="/dashboard/products">Products</Link><span>/</span><strong>New product</strong>
      </div>
      <section className="page-intro">
        <div>
          <span className="eyebrow-label">NEW DRAFT PRODUCT <i /></span>
          <h1>Add to your <em>catalog.</em></h1>
          <p>Products always start as private drafts. Unpublished products are never shown on public storefronts.</p>
        </div>
      </section>

      {query.message && <div className="status-toast" role="status"><span>!</span>{query.message}</div>}

      {!stores?.length ? (
        <section className="surface-card commerce-empty">
          <span>▧</span>
          <h3>Create a store first.</h3>
          <p>Every product belongs to one of your organization’s storefronts.</p>
          <Link className="button-primary" href="/dashboard/stores#new-store">Go to Store builder <span>↗</span></Link>
        </section>
      ) : (
        <form action={saveProductAction} className="store-form commerce-form">
          <div className="editor-section">
            <div className="editor-section-heading">
              <span className="section-index">01</span>
              <div>
                <h3>Product details</h3>
                <p>A default variant is created automatically so you can track price, SKU, and stock right away.</p>
              </div>
            </div>
            <div className="field-grid two-col">
              <label>
                Storefront
                <select name="store_id" required defaultValue={stores[0].id}>
                  {stores.map((store) => (
                    <option key={store.id} value={store.id}>{store.name} ({store.status})</option>
                  ))}
                </select>
              </label>
              <label>
                Product name
                <input name="name" required maxLength={200} placeholder="Handwoven Linen Tote" />
              </label>
              <label>
                URL slug <span className="field-aside">Optional — auto-generated if blank</span>
                <input name="slug" maxLength={120} placeholder="handwoven-linen-tote" />
              </label>
              <label>
                SKU <span className="field-aside">Unique within organization</span>
                <input name="sku" maxLength={64} placeholder="TOTE-001" />
              </label>
              <label className="field-wide">
                Description
                <textarea name="description" rows={4} maxLength={10000} placeholder="Materials, dimensions, care instructions…" />
              </label>
            </div>
          </div>

          <div className="editor-section">
            <div className="editor-section-heading">
              <span className="section-index">02</span>
              <div>
                <h3>Pricing &amp; inventory defaults</h3>
                <p>After saving, you can add options (like Size/Color), multiple variants, stock movements, and private product images.</p>
              </div>
            </div>
            <div className="field-grid two-col">
              <label>
                Base price
                <input name="price" type="text" inputMode="decimal" placeholder="45.00" />
              </label>
              <label>
                Compare-at price <span className="field-aside">Optional</span>
                <input name="compare_at_price" type="text" inputMode="decimal" placeholder="55.00" />
              </label>
              <label>
                Currency
                <input name="currency" defaultValue="USD" maxLength={3} minLength={3} pattern="[A-Za-z]{3}" required />
              </label>
              <label>
                Low-stock alert threshold
                <input name="low_stock_threshold" type="number" min={0} max={100000} defaultValue={5} required />
              </label>
              <label className="field-wide commerce-checkbox-label">
                <input type="hidden" name="track_inventory" value="false" />
                <input type="checkbox" name="track_inventory" value="true" defaultChecked />
                <span>Track inventory quantities for this product’s variants</span>
              </label>
            </div>
          </div>

          <div className="editor-savebar">
            <div><span className="draft-state-dot" /><span>Saved privately as <strong>draft</strong>. Publish only when variants &amp; pricing are ready.</span></div>
            <div className="commerce-inline-actions">
              <Link className="button-secondary" href="/dashboard/products">Cancel</Link>
              <button type="submit" className="button-primary">Create draft product <span>↗</span></button>
            </div>
          </div>
        </form>
      )}
    </DashboardShell>
  );
}
