'use server';

import { revalidatePath } from 'next/cache';
import { requireMerchant } from '@/lib/merchant';
import { paymentServiceClient } from '@/lib/payments/server-client';
import { encryptEnvelope } from '@/lib/payments/credentials.mjs';
import { isUuid, sanitizeNextError } from '@/lib/commerce/format';
import type { BusinessActionResult } from './business-actions';

const PROVIDERS = new Set(['custom_webhook', 'analytics_webhook', 'shipping_webhook']);
const CATEGORIES = new Set(['webhook', 'analytics', 'shipping']);
function field(form: FormData, key: string): string { return String(form.get(key) ?? '').trim(); }
function managerOnly(role: string): boolean { return role === 'owner' || role === 'admin'; }
function failure(error: { message?: string } | null, fallback: string): BusinessActionResult { return { ok: false, message: sanitizeNextError(error, fallback) }; }
function revalidateIntegrations() { revalidatePath('/dashboard/integrations'); revalidatePath('/dashboard'); }
function jsonObject(raw: string): Record<string, unknown> | null {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (JSON.stringify(parsed).length > 20000) return null;
    return parsed as Record<string, unknown>;
  } catch { return null; }
}
function validEndpoint(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.username && !url.password && url.hostname.length > 0;
  } catch { return false; }
}

async function existingCredentials(service: ReturnType<typeof paymentServiceClient>, integrationId: string, actorId: string) {
  const { data, error } = await service.rpc('get_merchant_integration_credentials', { p_integration_id: integrationId, p_actor_user_id: actorId });
  if (error || !data || typeof data !== 'object') return { error: failure(error, 'Could not load the existing integration credentials.'), credentials: {} as Record<string, unknown> };
  const credentials = (data as { credentials_encrypted?: unknown }).credentials_encrypted;
  return { error: null, credentials: credentials && typeof credentials === 'object' && !Array.isArray(credentials) ? credentials as Record<string, unknown> : {} };
}

export async function saveIntegrationAction(form: FormData): Promise<BusinessActionResult> {
  const { organizationId, role, user } = await requireMerchant();
  if (!managerOnly(role)) return { ok: false, message: 'Only a workspace owner or admin can manage integrations.' };
  const integrationId = field(form, 'integration_id') || null;
  if (integrationId && !isUuid(integrationId)) return { ok: false, message: 'Invalid integration identifier.' };
  const providerKey = field(form, 'provider_key');
  const category = field(form, 'category');
  const endpointUrl = field(form, 'endpoint_url');
  const enabled = form.getAll('enabled').includes('true');
  if (!PROVIDERS.has(providerKey) || !CATEGORIES.has(category)) return { ok: false, message: 'Choose a valid integration type.' };
  if (!validEndpoint(endpointUrl)) return { ok: false, message: 'Enter a complete HTTPS endpoint without embedded credentials.' };
  const configuration = jsonObject(field(form, 'configuration'));
  if (!configuration) return { ok: false, message: 'Configuration must be a JSON object smaller than 20 KB.' };
  let credentials: Record<string, unknown> = {};
  let hint = 'Not configured';
  const credentialJson = field(form, 'credential_json');
  try {
    const service = paymentServiceClient();
    if (credentialJson) {
      const parsed = jsonObject(credentialJson);
      if (!parsed || Object.keys(parsed).length === 0) return { ok: false, message: 'Credential JSON must be a non-empty object. Do not paste a password into a note field.' };
      credentials = encryptEnvelope(parsed) as unknown as Record<string, unknown>;
      hint = `Configured · ${Object.keys(parsed).length} field${Object.keys(parsed).length === 1 ? '' : 's'}`;
    } else if (integrationId) {
      const existing = await existingCredentials(service, integrationId, user.id);
      if (existing.error) return existing.error;
      credentials = existing.credentials;
      hint = Object.keys(credentials).length ? 'Existing encrypted credentials retained' : 'Not configured';
    }
    if (enabled && Object.keys(credentials).length === 0) return { ok: false, message: 'Add encrypted credentials before enabling this integration, or save it as disconnected.' };
    const { error } = await service.rpc('save_merchant_integration', {
      p_organization_id: organizationId,
      p_integration_id: integrationId,
      p_provider_key: providerKey,
      p_display_name: field(form, 'display_name'),
      p_category: category,
      p_endpoint_url: endpointUrl,
      p_configuration: configuration,
      p_enabled: enabled,
      p_credentials_encrypted: credentials,
      p_credential_hint: hint,
      p_actor_user_id: user.id,
    });
    if (error) return failure(error, 'Could not save this integration.');
  } catch (error) {
    return { ok: false, message: error instanceof Error && error.message.includes('not configured') ? 'Server credential encryption is not configured. No integration was changed.' : 'Could not save this integration securely. No secret was returned to the browser.' };
  }
  revalidateIntegrations();
  return { ok: true, message: integrationId ? 'Integration updated. Send a generic test event to check HTTPS reachability.' : 'Integration saved as a private configuration. Authenticated delivery is not configured by this form.' };
}

export async function testIntegrationAction(form: FormData): Promise<BusinessActionResult> {
  const { client, organizationId, role, user } = await requireMerchant();
  if (!managerOnly(role)) return { ok: false, message: 'Only a workspace owner or admin can test integrations.' };
  const integrationId = field(form, 'integration_id');
  if (!isUuid(integrationId)) return { ok: false, message: 'Invalid integration identifier.' };
  const { data: payload, error: listError } = await client.rpc('merchant_list_integrations', { p_organization_id: organizationId });
  if (listError) return failure(listError, 'Could not load this integration.');
  const integrations = Array.isArray((payload as { integrations?: unknown })?.integrations) ? (payload as { integrations: Array<Record<string, unknown>> }).integrations : [];
  const integration = integrations.find((entry) => entry.id === integrationId);
  if (!integration) return { ok: false, message: 'Integration not found in this workspace.' };
  if (integration.enabled !== true) return { ok: false, message: 'Enable and save the integration before testing it.' };
  const endpoint = String(integration.endpoint_url ?? '');
  if (!validEndpoint(endpoint)) return { ok: false, message: 'This integration has an invalid endpoint.' };
  try {
    const service = paymentServiceClient();
    // This is deliberately an unauthenticated reachability test. Do not decrypt
    // or send integration credentials; authenticated delivery is a separate flow.
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-vendora-event': 'connection_test' },
        body: JSON.stringify({ event: 'vendora.connection_test', integration_id: integrationId, occurred_at: new Date().toISOString() }),
        signal: controller.signal,
        cache: 'no-store',
        redirect: 'error',
      });
    } finally { clearTimeout(timeout); }
    const ok = response.ok;
    const message = ok ? `Endpoint returned HTTP ${response.status} to an unauthenticated test event; authenticated delivery is not verified.` : `Endpoint returned HTTP ${response.status}; connection remains unverified.`;
    const { error: recordError } = await service.rpc('record_merchant_integration_test', {
      p_integration_id: integrationId,
      p_actor_user_id: user.id,
      p_ok: ok,
      p_response_code: response.status,
      p_message: message,
    });
    if (recordError) return failure(recordError, 'The test ran, but its result could not be recorded.');
    revalidateIntegrations();
    return { ok, message: ok ? 'The endpoint accepted the generic test event. Authenticated delivery remains unverified.' : message };
  } catch (error) {
    const message = error instanceof Error && error.name === 'AbortError' ? 'Endpoint timed out after 8 seconds.' : 'Endpoint could not be reached or returned an unsafe redirect.';
    try {
      const service = paymentServiceClient();
      await service.rpc('record_merchant_integration_test', { p_integration_id: integrationId, p_actor_user_id: user.id, p_ok: false, p_response_code: null, p_message: message });
    } catch { /* preserve the safe buyer-facing result */ }
    revalidateIntegrations();
    return { ok: false, message };
  }
}

export async function deleteIntegrationAction(form: FormData): Promise<BusinessActionResult> {
  const { client, organizationId, role, user } = await requireMerchant();
  if (!managerOnly(role)) return { ok: false, message: 'Only a workspace owner or admin can delete integrations.' };
  const integrationId = field(form, 'integration_id');
  if (!isUuid(integrationId)) return { ok: false, message: 'Invalid integration identifier.' };
  const { data: payload, error: listError } = await client.rpc('merchant_list_integrations', { p_organization_id: organizationId });
  if (listError) return failure(listError, 'Could not verify this integration.');
  const integrations = Array.isArray((payload as { integrations?: unknown })?.integrations) ? (payload as { integrations: Array<{ id: string }> }).integrations : [];
  if (!integrations.some((entry) => entry.id === integrationId)) return { ok: false, message: 'Integration not found in this workspace; no changes were made.' };
  try {
    const service = paymentServiceClient();
    const { error } = await service.rpc('delete_merchant_integration', { p_integration_id: integrationId, p_actor_user_id: user.id });
    if (error) return failure(error, 'Could not delete this integration.');
  } catch { return { ok: false, message: 'Integration service credentials are not configured. No changes were made.' }; }
  revalidateIntegrations();
  return { ok: true, message: 'Integration and its event history deleted.' };
}
