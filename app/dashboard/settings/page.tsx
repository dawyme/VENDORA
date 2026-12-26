export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireMerchant } from '@/lib/merchant';
import { DashboardShell } from '../DashboardShell';
import { FlashMessages, EmptyState } from '../WorkspacePrimitives';
import { saveOrganizationSettingsAction } from '../business-actions';

type Settings = { legal_name: string; support_email: string | null; support_phone: string | null; address: Record<string, string>; country_code: string; currency: string; timezone: string; tax_registration_number: string; default_tax_rate_bps: number; guest_checkout: boolean; order_notes_enabled: boolean; require_phone: boolean; terms_url: string | null; updated_at: string | null };
type Search = { message?: string; saved?: string };

export default async function SettingsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const [{ client, organizationId, organizationName, user, role }, query] = await Promise.all([requireMerchant(), searchParams]);
  const canManage = role === 'owner' || role === 'admin';
  const { data, error } = await client.from('organization_settings').select('*').eq('organization_id', organizationId).maybeSingle();
  if (error) throw new Error('Unable to load organization settings.');
  const settings = (data ?? {}) as Partial<Settings>;
  const address = settings.address ?? {};
  const value = (key: keyof Settings, fallback: string | number = '') => String(settings[key] ?? fallback);

  return <DashboardShell organizationName={organizationName} userEmail={user.email ?? undefined} pageTitle="Settings">
    <section className="page-intro"><div><span className="eyebrow-label">BUSINESS SETTINGS <i /></span><h1>Your business, <em>documented.</em></h1><p>Keep your legal details, support channels, tax preferences and checkout choices in one private workspace.</p></div><div className="intro-actions"><Link className="button-secondary" href="/dashboard/team">Manage team ↗</Link></div></section>
    <FlashMessages message={query.message} saved={query.saved} />
    {!canManage ? <section className="surface-card commerce-panel"><EmptyState icon="settings" title="Settings are managed by owners and admins." description="You can view the workspace, but contact an owner or admin to change business details." /></section> : <form action={saveOrganizationSettingsAction} className="phase4-stack">
      <section className="surface-card commerce-panel"><div className="surface-heading"><div><span className="eyebrow-label">BUSINESS IDENTITY</span><h2>Company and support</h2></div><span className="quiet-badge">OWNER / ADMIN</span></div><div className="phase4-form-grid workspace-form-grid">
        <label>Workspace name<input name="name" required minLength={2} maxLength={100} defaultValue={organizationName} /></label><label>Legal name<input name="legal_name" maxLength={160} defaultValue={value('legal_name')} placeholder="Registered business name" /></label>
        <label>Support email<input name="support_email" type="email" maxLength={254} defaultValue={value('support_email')} placeholder="hello@example.com" /></label><label>Support phone<input name="support_phone" type="tel" maxLength={32} defaultValue={value('support_phone')} placeholder="+1 868 555 0100" /></label>
        <label>Country (ISO-2)<input name="country_code" required maxLength={2} defaultValue={value('country_code', 'TT')} /></label><label>Default currency<input name="currency" required maxLength={3} defaultValue={value('currency', 'USD')} /></label>
        <label>Timezone<input name="timezone" required maxLength={80} defaultValue={value('timezone', 'UTC')} placeholder="America/Port_of_Spain" /></label><label>Tax registration number<input name="tax_registration_number" maxLength={100} defaultValue={value('tax_registration_number')} /></label>
        <label>Default tax rate (basis points)<input name="default_tax_rate_bps" type="number" min={0} max={10000} defaultValue={value('default_tax_rate_bps', 0)} /><small>1000 = 10%. Checkout calculates tax on the server.</small></label><label>Terms URL (HTTPS)<input name="terms_url" type="url" maxLength={2048} defaultValue={value('terms_url')} placeholder="https://example.com/terms" /></label>
      </div></section>
      <section className="surface-card commerce-panel"><div className="surface-heading"><div><span className="eyebrow-label">DEFAULT ADDRESS</span><h2>Business address</h2></div></div><div className="phase4-form-grid workspace-form-grid">
        <label className="phase4-wide">Street address<input name="line1" maxLength={160} defaultValue={address.line1 ?? ''} /></label><label className="phase4-wide">Apartment, suite (optional)<input name="line2" maxLength={160} defaultValue={address.line2 ?? ''} /></label>
        <label>City<input name="city" maxLength={160} defaultValue={address.city ?? ''} /></label><label>State / region<input name="region" maxLength={160} defaultValue={address.region ?? ''} /></label><label>Postal code<input name="postal_code" maxLength={160} defaultValue={address.postal_code ?? ''} /></label><label>Country (ISO-2)<input name="address_country" maxLength={2} defaultValue={address.country ?? value('country_code', 'TT')} /></label>
      </div><p className="permission-note">This address is workspace metadata, not a customer shipping address. Checkout addresses are captured separately for each order.</p></section>
      <section className="surface-card commerce-panel"><div className="surface-heading"><div><span className="eyebrow-label">CHECKOUT PREFERENCES</span><h2>Customer experience</h2></div></div><div className="phase4-form-grid workspace-form-grid">
        <label className="workspace-checkbox-label"><input type="checkbox" name="guest_checkout" value="true" defaultChecked={settings.guest_checkout ?? true} /> Allow guest checkout</label><label className="workspace-checkbox-label"><input type="checkbox" name="order_notes_enabled" value="true" defaultChecked={settings.order_notes_enabled ?? true} /> Allow order notes</label><label className="workspace-checkbox-label"><input type="checkbox" name="require_phone" value="true" defaultChecked={settings.require_phone ?? false} /> Require a phone number at checkout</label>
      </div><p className="permission-note">These preferences are saved for your workspace. Existing payment providers and verified order records are not changed by this form.</p><button className="button-primary" type="submit">Save business settings <span>↗</span></button></section>
    </form>}
  </DashboardShell>;
}
