import { formatMoney } from '@/lib/commerce/format';
import { deleteShippingZoneAction, deleteShippingZoneMethodAction, saveShippingZoneAction, saveShippingZoneMethodAction } from '../content-actions';

export type ShippingZone = { id: string; store_id: string; name: string; countries: string[]; postal_rules: Array<{ match: 'exact' | 'prefix'; postal_code: string }>; status: 'active' | 'inactive'; position: number };
export type ZoneMethod = { zone_id: string; method_id: string };
export type ZoneStore = { id: string; name: string };
export type ZoneMethodOption = { id: string; store_id: string; code: string; name: string; rate_minor: number; currency: string; active: boolean };

function ZoneForm({ stores, zone }: { stores: ZoneStore[]; zone?: ShippingZone }) {
  return <form action={saveShippingZoneAction} className="phase4-form-grid workspace-form-grid">
    {zone && <input type="hidden" name="zone_id" value={zone.id} />}
    <label>Store<select name="store_id" required defaultValue={zone?.store_id ?? stores[0]?.id}>{stores.map((store) => <option value={store.id} key={store.id}>{store.name}</option>)}</select></label>
    <label>Zone name<input name="name" required maxLength={100} defaultValue={zone?.name ?? ''} placeholder="Island delivery" /></label>
    <label>Countries (ISO-2, comma-separated)<input name="countries" required defaultValue={zone?.countries.join(', ') ?? 'TT'} placeholder="TT, JM, BB" /></label>
    <label>Status<select name="status" defaultValue={zone?.status ?? 'active'}><option value="active">Active</option><option value="inactive">Inactive</option></select></label>
    <label>Position<input name="position" type="number" min={0} defaultValue={zone?.position ?? 0} /></label>
    <label className="phase4-wide">Postal rules (JSON array)<textarea name="postal_rules" rows={3} defaultValue={zone?.postal_rules.length ? JSON.stringify(zone.postal_rules, null, 2) : '[]'} placeholder={'[{"match":"prefix","postal_code":"1"}]'} /><small>Optional. Use exact or prefix matching; an empty array allows the whole country.</small></label>
    <button className="button-primary" type="submit">{zone ? 'Save zone' : 'Create zone'} <span>↗</span></button>
  </form>;
}

export function ShippingZones({ stores, methods, zones, assignments, canManage }: { stores: ZoneStore[]; methods: ZoneMethodOption[]; zones: ShippingZone[]; assignments: ZoneMethod[]; canManage: boolean }) {
  return <section className="surface-card commerce-panel" style={{ marginTop: 16 }}><div className="surface-heading"><div><span className="eyebrow-label">DESTINATION ZONES</span><h2>Shipping zones & availability</h2></div><span className="quiet-badge">{canManage ? 'OWNER / ADMIN' : 'READ ONLY'}</span></div>
    <p className="phase4-note">When a store has active zones, checkout accepts a method only for the matching destination country and postal rule. With no active zones, existing shipping methods keep their flat-rate behavior.</p>
    {canManage && <details className="phase4-details workspace-add-link" open={zones.length === 0}><summary>Create a shipping zone</summary><ZoneForm stores={stores} /></details>}
    {zones.length === 0 ? <p className="phase4-empty">No zones configured. Existing shipping methods remain available using the legacy flat-rate flow.</p> : <div className="workspace-zone-list">{zones.map((zone) => { const storeMethods = methods.filter((method) => method.store_id === zone.store_id); const assigned = new Set(assignments.filter((entry) => entry.zone_id === zone.id).map((entry) => entry.method_id)); return <article className="workspace-zone-card" key={zone.id}><div className="surface-heading"><div><span className="eyebrow-label">{stores.find((store) => store.id === zone.store_id)?.name ?? 'Store'} · {zone.countries.join(', ')}</span><h3>{zone.name}</h3></div><span className={`phase4-tag ${zone.status === 'active' ? 'succeeded' : 'pending'}`}>{zone.status}</span></div><p><strong>Postal rules:</strong> <code>{zone.postal_rules.length ? JSON.stringify(zone.postal_rules) : 'Entire selected countries'}</code></p><div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>METHOD</th><th>RATE</th><th>ASSIGNMENT</th>{canManage && <th>ACTION</th>}</tr></thead><tbody>{storeMethods.length === 0 ? <tr><td colSpan={canManage ? 4 : 3} className="phase4-empty">Add a shipping method for this store first.</td></tr> : storeMethods.map((method) => <tr key={method.id}><td><strong>{method.name}</strong><small><code>{method.code}</code> · {method.active ? 'active' : 'inactive'}</small></td><td>{formatMoney(method.rate_minor, method.currency)}</td><td>{assigned.has(method.id) ? 'Assigned to this zone' : 'Not assigned'}</td>{canManage && <td>{assigned.has(method.id) ? <form action={deleteShippingZoneMethodAction}><input type="hidden" name="zone_id" value={zone.id} /><input type="hidden" name="method_id" value={method.id} /><button className="button-outline-danger" type="submit">Remove</button></form> : <form action={saveShippingZoneMethodAction}><input type="hidden" name="zone_id" value={zone.id} /><input type="hidden" name="method_id" value={method.id} /><button className="button-secondary" type="submit">Assign</button></form>}</td>}</tr>)}</tbody></table></div>{canManage && <><details className="phase4-details"><summary>Edit zone</summary><ZoneForm stores={stores} zone={zone} /></details><form action={deleteShippingZoneAction}><input type="hidden" name="zone_id" value={zone.id} /><button className="button-outline-danger" type="submit">Delete zone</button></form></>}</article>; })}</div>}
  </section>;
}
