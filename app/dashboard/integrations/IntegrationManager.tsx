'use client';

import { useState, useTransition, type FormEvent } from 'react';
import { deleteIntegrationAction, saveIntegrationAction, testIntegrationAction } from '../integration-actions';
import type { BusinessActionResult } from '../business-actions';

export type Integration = { id: string; provider_key: string; display_name: string; category: string; endpoint_url: string; configuration: Record<string, unknown>; status: string; enabled: boolean; credential_hint: string; last_test_at: string | null; last_test_result: string | null; updated_at: string };
export type IntegrationEvent = { id: string; integration_id: string; event_type: string; status: string; response_code: number | null; message: string; created_at: string };
type Props = { integrations: Integration[]; events: IntegrationEvent[]; canManage: boolean };

const providerLabels: Record<string, string> = { custom_webhook: 'Custom webhook', analytics_webhook: 'Analytics webhook', shipping_webhook: 'Shipping webhook' };

function IntegrationForm({ integration, onSubmit }: { integration?: Integration; onSubmit: (event: FormEvent<HTMLFormElement>) => void }) {
  return <form className="phase4-form-grid workspace-form-grid" onSubmit={onSubmit}>
    {integration && <><input type="hidden" name="integration_id" value={integration.id} /><input type="hidden" name="provider_key" value={integration.provider_key} /></>}
    {!integration && <label>Integration type<select name="provider_key" defaultValue="custom_webhook"><option value="custom_webhook">Custom webhook</option><option value="analytics_webhook">Analytics webhook</option><option value="shipping_webhook">Shipping webhook</option></select></label>}
    <label>Display name<input name="display_name" required minLength={2} maxLength={100} defaultValue={integration?.display_name ?? ''} placeholder="Order events receiver" /></label>
    <label>Category<select name="category" defaultValue={integration?.category ?? 'webhook'}><option value="webhook">Webhook</option><option value="analytics">Analytics</option><option value="shipping">Shipping</option></select></label>
    <label className="phase4-wide">HTTPS endpoint<input name="endpoint_url" type="url" required maxLength={2048} defaultValue={integration?.endpoint_url ?? ''} placeholder="https://example.com/vendora/events" /></label>
    <label className="phase4-wide">Configuration (JSON object)<textarea name="configuration" rows={3} defaultValue={integration && Object.keys(integration.configuration ?? {}).length ? JSON.stringify(integration.configuration, null, 2) : '{}'} placeholder={'{"events":["order.paid"]}'} /></label>
    <label className="phase4-wide">Credential JSON <small>(encrypted in the server; never returned to this page)</small><textarea name="credential_json" rows={3} placeholder={integration ? 'Leave empty to retain existing encrypted credentials' : '{"apiKey":"..."}'} /></label>
    <label className="workspace-checkbox-label"><input type="checkbox" name="enabled" value="true" defaultChecked={integration?.enabled ?? false} /> Enable this integration</label>
    <button className="button-primary" type="submit">{integration ? 'Save integration' : 'Save integration'} <span>↗</span></button>
  </form>;
}

export function IntegrationManager({ integrations, events, canManage }: Props) {
  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<BusinessActionResult | null>(null);
  const run = (form: FormData, action: (data: FormData) => Promise<BusinessActionResult>) => {
    setFeedback(null);
    startTransition(async () => {
      try { setFeedback(await action(form)); } catch { setFeedback({ ok: false, message: 'The request could not be completed. Please try again.' }); }
    });
  };
  const submit = (event: FormEvent<HTMLFormElement>, action: (data: FormData) => Promise<BusinessActionResult>) => {
    event.preventDefault(); if (!pending) run(new FormData(event.currentTarget), action);
  };
  return <div className="workspace-integration-manager">
    {feedback && <div className={`status-toast ${feedback.ok ? 'success-toast' : ''}`} role="status"><span>{feedback.ok ? '✓' : '!'}</span>{feedback.message}</div>}
    {canManage && <section id="new-integration" className="surface-card commerce-panel workspace-create-panel"><div className="surface-heading"><div><span className="eyebrow-label">NEW INTEGRATION</span><h2>Connect an HTTPS receiver</h2></div><span className="quiet-badge">SECRETS STAY SERVER-SIDE</span></div><IntegrationForm onSubmit={(event) => submit(event, saveIntegrationAction)} /></section>}
    <div className="workspace-integration-list">{integrations.length === 0 ? <section className="surface-card commerce-panel"><div className="commerce-empty"><span>↗</span><h3>No integrations configured.</h3><p>Add a real HTTPS endpoint when you have a receiver ready. Nothing is marked connected automatically.</p></div></section> : integrations.map((integration) => <section className="surface-card commerce-panel workspace-integration-card" key={integration.id}><div className="surface-heading"><div><span className="eyebrow-label">{providerLabels[integration.provider_key] ?? integration.provider_key} · {integration.category}</span><h2>{integration.display_name}</h2></div><span className={`phase4-tag ${integration.status === 'connected' ? 'succeeded' : integration.status === 'error' ? 'failed' : 'pending'}`}>{integration.status}</span></div><div className="commerce-kv"><div className="phase4-wide"><small>Endpoint</small><code>{integration.endpoint_url}</code></div><div><small>Credentials</small><span>{integration.credential_hint || 'Not configured'}</span></div><div><small>Last test</small><span>{integration.last_test_at ? new Date(integration.last_test_at).toLocaleString() : 'Not tested'}</span></div><div className="phase4-wide"><small>Result</small><span>{integration.last_test_result || 'No test result yet'}</span></div></div>
      {canManage && <><details className="phase4-details"><summary>Edit integration</summary><IntegrationForm integration={integration} onSubmit={(event) => submit(event, saveIntegrationAction)} /></details><div className="phase4-inline-form workspace-card-actions"><form onSubmit={(event) => submit(event, testIntegrationAction)}><input type="hidden" name="integration_id" value={integration.id} /><button className="button-secondary" type="submit" disabled={pending || !integration.enabled}>{pending ? 'Sending…' : 'Send test event'}</button></form><form onSubmit={(event) => submit(event, deleteIntegrationAction)}><input type="hidden" name="integration_id" value={integration.id} /><button className="button-outline-danger" type="submit" disabled={pending}>Delete</button></form></div></>}
      {!canManage && <p className="permission-note">Your staff role can view integration status. Ask an owner or admin to change it.</p>}
    </section>)}</div>
    <section className="surface-card commerce-panel" style={{ marginTop: 16 }}><div className="surface-heading"><div><span className="eyebrow-label">EVENT HISTORY</span><h2>Latest test events</h2></div><span className="quiet-badge">CURATED METADATA ONLY</span></div>{events.length === 0 ? <p className="phase4-empty">No integration events yet. Test an enabled endpoint to create a real result.</p> : <div className="commerce-table-wrap"><table className="commerce-table"><thead><tr><th>INTEGRATION</th><th>EVENT</th><th>RESULT</th><th>HTTP</th><th>MESSAGE</th><th>DATE</th></tr></thead><tbody>{events.map((event) => <tr key={event.id}><td>{integrations.find((entry) => entry.id === event.integration_id)?.display_name ?? 'Removed integration'}</td><td>{event.event_type}</td><td><span className={`phase4-tag ${event.status === 'succeeded' ? 'succeeded' : 'failed'}`}>{event.status}</span></td><td>{event.response_code ?? '—'}</td><td>{event.message || '—'}</td><td>{new Date(event.created_at).toLocaleString()}</td></tr>)}</tbody></table></div>}</section>
  </div>;
}
