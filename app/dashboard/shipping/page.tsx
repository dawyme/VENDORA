export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../DashboardShell';
import { formatMoney } from '@/lib/commerce/format';
import { saveShippingConfigurationAction, saveShippingMethodAction } from '../phase4-actions';
import { ShippingZones, type ShippingZone, type ZoneMethod } from './ShippingZones';

type Store = { id: string; name: string; slug: string; status: string };
type ShippingConfig = {
  id: string;
  store_id: string;
  origin_address: Record<string, string>;
  handling_days: number;
  default_currency: string;
  notes: string;
};
type ShippingMethod = {
  id: string;
  store_id: string;
  code: string;
  name: string;
  description: string;
  rate_minor: number;
  currency: string;
  estimated_days_min: number;
  estimated_days_max: number;
  active: boolean;
  position: number;
};

export default async function ShippingPage({ searchParams }: { searchParams: Promise<{ message?: string; saved?: string }> }) {
  const [{ client, organizationId, organizationName, user, role }, query] = await Promise.all([requireMerchant(), searchParams]);
  const canManage = role === 'owner' || role === 'admin';

  const [storesResult, configsResult, methodsResult, zonesResult, zoneMethodsResult] = await Promise.all([
    client.from('stores').select('id,name,slug,status').order('created_at', { ascending: false }),
    client.from('shipping_configurations').select('id,store_id,origin_address,handling_days,default_currency,notes').eq('organization_id', organizationId),
    client.from('shipping_methods').select('id,store_id,code,name,description,rate_minor,currency,estimated_days_min,estimated_days_max,active,position').order('position', { ascending: true }).limit(100),
    client.from('shipping_zones').select('id,store_id,name,countries,postal_rules,status,position').order('position'),
    client.from('shipping_zone_methods').select('zone_id,method_id'),
  ]);
  if (storesResult.error || configsResult.error || methodsResult.error || zonesResult.error || zoneMethodsResult.error) throw new Error('Unable to load shipping settings.');

  const stores = (storesResult.data ?? []) as Store[];
  const configs = (configsResult.data ?? []) as ShippingConfig[];
  const methods = (methodsResult.data ?? []) as ShippingMethod[];
  const zones = (zonesResult.data ?? []) as ShippingZone[];
  const zoneMethods = (zoneMethodsResult.data ?? []) as ZoneMethod[];
  const defaultStoreId = stores[0]?.id ?? '';
  const config = configs.find((entry) => entry.store_id === defaultStoreId) ?? configs[0];

  return (
    <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Shipping">
      <section className="page-intro">
        <div>
          <span className="eyebrow-label">SHIPPING CONFIGURATION <i /></span>
          <h1>Shipping, <em>set up.</em></h1>
          <p>Origin addresses, shipping methods, flat rates, delivery estimates and immutable per-order address snapshots.</p>
        </div>
        <div className="intro-actions"><Link className="button-secondary" href="/dashboard/fulfilment">Fulfilment ↗</Link></div>
      </section>
      {query.message && <div className="status-toast" role="status"><span>!</span>{query.message}</div>}
      {query.saved && <div className="status-toast success-toast" role="status"><span>✓</span>{query.saved}</div>}

      {stores.length === 0 ? <div className="phase4-note">Create a store before configuring shipping.</div> : (
        <div className="phase4-two-col">
          <section className="surface-card commerce-panel">
            <div className="surface-heading"><div><span className="eyebrow-label">ORIGIN & HANDLING</span><h2>Shipping configuration</h2></div><span className="quiet-badge">{canManage ? 'OWNER / ADMIN' : 'READ ONLY'}</span></div>
            {canManage ? (
              <form action={saveShippingConfigurationAction} className="phase4-form-grid">
                <label className="phase4-wide">Store<select name="store_id" defaultValue={config?.store_id ?? defaultStoreId}>{stores.map((store) => <option value={store.id} key={store.id}>{store.name} ({store.status})</option>)}</select></label>
                <label className="phase4-wide">Origin street<input name="line1" maxLength={160} defaultValue={config?.origin_address?.line1 ?? ''} /></label>
                <label className="phase4-wide">Origin street 2<input name="line2" maxLength={160} defaultValue={config?.origin_address?.line2 ?? ''} /></label>
                <label>City<input name="city" maxLength={160} defaultValue={config?.origin_address?.city ?? ''} /></label>
                <label>Region<input name="region" maxLength={160} defaultValue={config?.origin_address?.region ?? ''} /></label>
                <label>Postal code<input name="postal_code" maxLength={160} defaultValue={config?.origin_address?.postal_code ?? ''} /></label>
                <label>Country<input name="country" maxLength={160} defaultValue={config?.origin_address?.country ?? ''} /></label>
                <label>Handling days<input name="handling_days" type="number" min={0} max={60} defaultValue={config?.handling_days ?? 1} /></label>
                <label>Default currency<input name="currency" maxLength={3} defaultValue={config?.default_currency ?? 'USD'} /></label>
                <label className="phase4-wide">Notes<textarea name="notes" maxLength={500} rows={2} defaultValue={config?.notes ?? ''} /></label>
                <button className="button-primary" type="submit">Save configuration</button>
              </form>
            ) : <p className="phase4-note">Only owners and admins can change shipping configuration.</p>}
          </section>

          <section className="surface-card commerce-panel">
            <div className="surface-heading"><div><span className="eyebrow-label">CUSTOMER OPTIONS</span><h2>Shipping methods</h2></div></div>
            <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>METHOD</th><th>RATE</th><th>ESTIMATE</th><th>STATUS</th></tr></thead><tbody>
              {methods.length === 0 && <tr><td colSpan={4} className="phase4-empty">No shipping methods yet. Customer checkout stays unavailable until one is active.</td></tr>}
              {methods.map((method) => <tr key={method.id}>
                <td><strong>{method.name}</strong><small><code>{method.code}</code> · {method.currency}</small></td>
                <td>{formatMoney(method.rate_minor, method.currency)}</td>
                <td>{method.estimated_days_min}–{method.estimated_days_max} days</td>
                <td><span className={`phase4-tag ${method.active ? 'succeeded' : 'pending'}`}>{method.active ? 'ACTIVE' : 'INACTIVE'}</span></td>
              </tr>)}
            </tbody></table></div>
            {canManage && <div className="phase4-stack" style={{ marginTop: 16 }}>
              <h3>Add a method</h3>
              <form action={saveShippingMethodAction} className="phase4-form-grid">
                <input type="hidden" name="method_id" value="" />
                <label className="phase4-wide">Store<select name="store_id" defaultValue={defaultStoreId}>{stores.map((store) => <option value={store.id} key={store.id}>{store.name}</option>)}</select></label>
                <label>Code<input name="code" placeholder="standard" required /></label>
                <label>Name<input name="name" placeholder="Standard delivery" required /></label>
                <label>Rate<input name="rate" inputMode="decimal" placeholder="10.00" defaultValue="0.00" required /></label>
                <label>Currency<input name="currency" maxLength={3} defaultValue="USD" /></label>
                <label>Min days<input name="estimated_days_min" type="number" min={0} max={90} defaultValue={2} /></label>
                <label>Max days<input name="estimated_days_max" type="number" min={0} max={90} defaultValue={7} /></label>
                <label>Position<input name="position" type="number" min={0} max={1000} defaultValue={0} /></label>
                <label className="phase4-wide">Description<input name="description" maxLength={300} placeholder="Tracked delivery" /></label>
                <label className="phase4-wide"><input type="checkbox" name="active" value="true" defaultChecked style={{ minHeight: 'auto' }} /> Active for customer checkout</label>
                <button className="button-primary" type="submit">Add method</button>
              </form>
              {methods.map((method) => <details key={method.id}><summary>Edit {method.name}</summary>
                <form action={saveShippingMethodAction} className="phase4-form-grid" style={{ marginTop: 10 }}>
                  <input type="hidden" name="method_id" value={method.id} />
                  <input type="hidden" name="store_id" value={method.store_id} />
                  <label>Code<input name="code" defaultValue={method.code} /></label>
                  <label>Name<input name="name" defaultValue={method.name} /></label>
                  <label>Rate<input name="rate" defaultValue={(method.rate_minor / 100).toFixed(2)} /></label>
                  <label>Currency<input name="currency" defaultValue={method.currency} /></label>
                  <label>Min days<input name="estimated_days_min" type="number" defaultValue={method.estimated_days_min} /></label>
                  <label>Max days<input name="estimated_days_max" type="number" defaultValue={method.estimated_days_max} /></label>
                  <label>Position<input name="position" type="number" defaultValue={method.position} /></label>
                  <label className="phase4-wide">Description<input name="description" defaultValue={method.description} /></label>
                  <label className="phase4-wide"><input type="checkbox" name="active" value="true" defaultChecked={method.active} style={{ minHeight: 'auto' }} /> Active</label>
                  <button className="button-secondary" type="submit">Save changes</button>
                </form>
              </details>)}
            </div>}
          </section>
        </div>
      )}
      {stores.length > 0 && <ShippingZones stores={stores} methods={methods} zones={zones} assignments={zoneMethods} canManage={canManage} />}
    </DashboardShell>
  );
}
