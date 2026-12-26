import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { SupplierError } from './errors';
import { decryptSupplierCredentialsObject, encryptSupplierCredentialsObject, supplierCredentialHint } from './security';
import { supplierServiceClient } from './server-client';
import type { SupplierConnectionCredentials, SupplierConnectionSettings, SupplierIntegrationStatus } from './types';

export interface SupplierConnectionRow {
  id: string;
  organization_id: string;
  provider_key: string;
  display_name: string;
  supplier_type: string;
  status: string;
  enabled: boolean;
  automatic_sync_enabled: boolean;
  sync_interval_minutes: number | null;
  verified_at: string | null;
  last_sync_at: string | null;
  last_sync_status: string | null;
  last_error: string | null;
  api_mode: string | null;
  region: string | null;
  integration_status: string | null;
  credential_hint: string | null;
  webhook_secret_hint: string | null;
  settings: Record<string, unknown>;
  last_connection_test_at: string | null;
  last_connection_test_ok: boolean | null;
  created_at: string;
  updated_at: string;
}

export interface SupplierCredentials {
  connectionId: string;
  organizationId: string;
  providerKey: string;
  supplierType: string;
  apiMode: string | null;
  status: string;
  enabled: boolean;
  integrationStatus: SupplierIntegrationStatus | null;
  region: string | null;
  credentials: SupplierConnectionCredentials;
  webhookSecret: string | null;
  settings: SupplierConnectionSettings;
}

function fail(operation: string, error?: unknown): never {
  void error;
  throw new SupplierError(`${operation} failed.`, { safeMessage: `Unable to ${operation.replace(/_/g, ' ')}.` });
}

function settingsFrom(value: unknown): SupplierConnectionSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const settings: SupplierConnectionSettings = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean' || raw === null) settings[key] = raw;
  }
  return settings;
}

function rowFrom(value: Record<string, unknown>): SupplierConnectionRow {
  return {
    id: String(value.id),
    organization_id: String(value.organization_id),
    provider_key: String(value.provider_key),
    display_name: String(value.display_name),
    supplier_type: String(value.supplier_type),
    status: String(value.status),
    enabled: Boolean(value.enabled),
    automatic_sync_enabled: Boolean(value.automatic_sync_enabled),
    sync_interval_minutes: typeof value.sync_interval_minutes === 'number' ? value.sync_interval_minutes : null,
    verified_at: value.verified_at ? String(value.verified_at) : null,
    last_sync_at: value.last_sync_at ? String(value.last_sync_at) : null,
    last_sync_status: value.last_sync_status ? String(value.last_sync_status) : null,
    last_error: value.last_error ? String(value.last_error) : null,
    api_mode: value.api_mode ? String(value.api_mode) : null,
    region: value.region ? String(value.region) : null,
    integration_status: value.integration_status ? String(value.integration_status) : null,
    credential_hint: value.credential_hint ? String(value.credential_hint) : null,
    webhook_secret_hint: value.webhook_secret_hint ? String(value.webhook_secret_hint) : null,
    settings: (value.settings && typeof value.settings === 'object' && !Array.isArray(value.settings)) ? value.settings as Record<string, unknown> : {},
    last_connection_test_at: value.last_connection_test_at ? String(value.last_connection_test_at) : null,
    last_connection_test_ok: typeof value.last_connection_test_ok === 'boolean' ? value.last_connection_test_ok : null,
    created_at: String(value.created_at),
    updated_at: String(value.updated_at),
  };
}

export async function listSupplierConnections(client: SupabaseClient, organizationId: string): Promise<SupplierConnectionRow[]> {
  const { data, error } = await client.from('supplier_connections')
    .select('id,organization_id,provider_key,display_name,supplier_type,status,enabled,automatic_sync_enabled,sync_interval_minutes,verified_at,last_sync_at,last_sync_status,last_error,api_mode,region,integration_status,credential_hint,webhook_secret_hint,settings,last_connection_test_at,last_connection_test_ok,created_at,updated_at')
    .eq('organization_id', organizationId)
    .order('created_at', { ascending: false });
  if (error) fail('load supplier connections', error);
  return (data ?? []).map((row) => rowFrom(row as Record<string, unknown>));
}

export async function getSupplierConnection(client: SupabaseClient, connectionId: string, organizationId: string): Promise<SupplierConnectionRow | null> {
  const { data, error } = await client.from('supplier_connections')
    .select('id,organization_id,provider_key,display_name,supplier_type,status,enabled,automatic_sync_enabled,sync_interval_minutes,verified_at,last_sync_at,last_sync_status,last_error,api_mode,region,integration_status,credential_hint,webhook_secret_hint,settings,last_connection_test_at,last_connection_test_ok,created_at,updated_at')
    .eq('id', connectionId).eq('organization_id', organizationId).maybeSingle();
  if (error) fail('load supplier connection', error);
  return data ? rowFrom(data as Record<string, unknown>) : null;
}

/** Service-role-only credential projection. Plaintext never leaves the server. */
export async function loadSupplierCredentials(connectionId: string): Promise<SupplierCredentials | null> {
  const client = supplierServiceClient();
  const { data, error } = await client.rpc('get_supplier_connection_credentials', { p_connection_id: connectionId });
  if (error || !data || typeof data !== 'object') return null;
  const row = data as Record<string, unknown>;
  if (!row.connection_id || row.provider_key === undefined) return null;
  let credentials: SupplierConnectionCredentials = {};
  if (row.credentials_encrypted && typeof row.credentials_encrypted === 'object') {
    credentials = decryptSupplierCredentialsObject(row.credentials_encrypted);
  }
  let webhookSecret: string | null = null;
  if (row.webhook_secret_encrypted && typeof row.webhook_secret_encrypted === 'object') {
    const secret = decryptSupplierCredentialsObject(row.webhook_secret_encrypted);
    webhookSecret = secret.value ?? secret.secret ?? null;
    if (webhookSecret === null && Object.keys(secret).length === 1) webhookSecret = Object.values(secret)[0] ?? null;
  }
  return {
    connectionId: String(row.connection_id),
    organizationId: String(row.organization_id),
    providerKey: String(row.provider_key),
    supplierType: String(row.supplier_type),
    apiMode: row.api_mode ? String(row.api_mode) : null,
    status: String(row.status),
    enabled: Boolean(row.enabled),
    integrationStatus: (row.integration_status as SupplierIntegrationStatus) ?? null,
    region: row.region ? String(row.region) : null,
    credentials,
    webhookSecret,
    settings: settingsFrom(row.settings),
  };
}

export interface SaveSupplierConnectionInput {
  organizationId: string;
  providerKey: string;
  displayName: string;
  supplierType: string;
  credentials: SupplierConnectionCredentials;
  apiMode: 'test' | 'live' | null;
  region: string | null;
  settings: SupplierConnectionSettings;
  actorUserId: string;
}

export async function saveSupplierConnection(client: SupabaseClient, input: SaveSupplierConnectionInput): Promise<string> {
  const envelope = Object.keys(input.credentials).length ? encryptSupplierCredentialsObject(input.credentials) : null;
  const hint = Object.values(input.credentials).find((value) => value.trim()) ?? '';
  const { data, error } = await client.rpc('save_supplier_connection', {
    p_organization_id: input.organizationId,
    p_provider_key: input.providerKey,
    p_display_name: input.displayName,
    p_supplier_type: input.supplierType,
    p_credentials_encrypted: envelope,
    p_credential_hint: hint ? supplierCredentialHint(hint) : null,
    p_api_mode: input.apiMode,
    p_region: input.region,
    p_settings: input.settings,
    p_actor_user_id: input.actorUserId,
  });
  if (error || !data) fail('save supplier connection', error);
  return String(data);
}

export interface UpdateSupplierConnectionInput {
  connectionId: string;
  organizationId: string;
  displayName: string;
  enabled: boolean;
  automaticSyncEnabled: boolean;
  syncIntervalMinutes: number | null;
  settings: SupplierConnectionSettings;
  credentials?: SupplierConnectionCredentials;
  webhookSecret?: string;
  apiMode?: 'test' | 'live' | null;
  region?: string | null;
  actorUserId: string;
}

export async function updateSupplierConnection(client: SupabaseClient, input: UpdateSupplierConnectionInput): Promise<void> {
  const envelope = input.credentials && Object.keys(input.credentials).length ? encryptSupplierCredentialsObject(input.credentials) : null;
  const hint = input.credentials ? Object.values(input.credentials).find((value) => value.trim()) ?? '' : null;
  const webhookEnvelope = input.webhookSecret ? encryptSupplierCredentialsObject({ value: input.webhookSecret }) : null;
  const { error } = await client.rpc('update_supplier_connection', {
    p_connection_id: input.connectionId,
    p_organization_id: input.organizationId,
    p_display_name: input.displayName,
    p_enabled: input.enabled,
    p_automatic_sync_enabled: input.automaticSyncEnabled,
    p_sync_interval_minutes: input.syncIntervalMinutes,
    p_settings: input.settings,
    p_credentials_encrypted: envelope,
    p_credential_hint: hint ? supplierCredentialHint(hint) : null,
    p_webhook_secret_encrypted: webhookEnvelope,
    p_webhook_secret_hint: input.webhookSecret ? '••••webhook' : null,
    p_api_mode: input.apiMode ?? null,
    p_region: input.region ?? null,
    p_actor_user_id: input.actorUserId,
  });
  if (error) fail('update supplier connection', error);
}

export async function deleteSupplierConnection(client: SupabaseClient, connectionId: string, organizationId: string, actorUserId: string): Promise<void> {
  const { error } = await client.rpc('delete_supplier_connection', {
    p_connection_id: connectionId, p_organization_id: organizationId, p_actor_user_id: actorUserId,
  });
  if (error) fail('delete supplier connection', error);
}

export async function markSupplierConnectionTested(client: SupabaseClient, connectionId: string, ok: boolean, message: string, actorUserId: string): Promise<void> {
  const { error } = await client.rpc('mark_supplier_connection_tested', {
    p_connection_id: connectionId, p_ok: ok, p_message: message, p_actor_user_id: actorUserId,
  });
  if (error) fail('record supplier connection test', error);
}

export interface SyncRunInput {
  connectionId: string;
  operation: string;
  idempotencyKey: string;
  status: 'running' | 'succeeded' | 'partial' | 'failed';
  itemsSeen: number;
  itemsUpdated: number;
  safeError?: string | null;
  attempts: number;
  actorUserId: string;
}

export async function recordSupplierSyncRun(client: SupabaseClient, input: SyncRunInput): Promise<string> {
  const { data, error } = await client.rpc('record_supplier_sync_run', {
    p_connection_id: input.connectionId,
    p_operation: input.operation,
    p_idempotency_key: input.idempotencyKey,
    p_status: input.status,
    p_items_seen: input.itemsSeen,
    p_items_updated: input.itemsUpdated,
    p_safe_error: input.safeError ?? null,
    p_attempts: input.attempts,
    p_actor_user_id: input.actorUserId,
  });
  if (error || !data) fail('record supplier sync run', error);
  return String(data);
}

export async function saveSupplierSyncCursor(client: SupabaseClient, connectionId: string, cursor: string | null, actorUserId: string): Promise<void> {
  const { error } = await client.rpc('save_supplier_sync_cursor', {
    p_connection_id: connectionId, p_cursor: cursor, p_actor_user_id: actorUserId,
  });
  if (error) fail('save supplier sync cursor', error);
}

/**
 * Actor handling (enforced in the database by
 * 20261226120000_supplier_actor_and_paid_order_guards.sql): for signed-in
 * callers the RPCs identify the actor from auth.uid() and never trust a
 * supplied user ID. Only the service-role client may pass an explicit actor
 * (scheduled sync / webhook processing) or omit one for system records
 * (webhook events and operation logs). The value passed here is therefore
 * either the authenticated user's own ID or a service-side actor — it is
 * never authorization by itself.
 */
export async function recordSupplierLog(client: SupabaseClient, input: {
  connectionId: string; operation: string; level: 'info' | 'warning' | 'error'; message: string; metadata?: Record<string, unknown>; actorUserId: string | null;
}): Promise<string> {
  const { data, error } = await client.rpc('record_supplier_operation_log', {
    p_connection_id: input.connectionId,
    p_operation: input.operation,
    p_level: input.level,
    p_message: input.message.slice(0, 500),
    p_metadata: input.metadata ?? {},
    p_actor_user_id: input.actorUserId,
  });
  if (error || !data) fail('record supplier log', error);
  return String(data);
}

export async function saveSupplierProduct(client: SupabaseClient, input: {
  connectionId: string; organizationId: string; product: import('./types').SupplierProduct; actorUserId: string;
}): Promise<string> {
  const { data, error } = await client.rpc('save_supplier_product', {
    p_connection_id: input.connectionId,
    p_organization_id: input.organizationId,
    p_external_product_id: input.product.externalProductId,
    p_name: input.product.name,
    p_description: input.product.description,
    p_images: input.product.images,
    p_sku: input.product.sku,
    p_cost_minor: input.product.costMinor,
    p_currency: input.product.currency,
    p_availability: input.product.availability,
    p_shipping_information: input.product.shippingInformation,
    p_provider_metadata: input.product.providerMetadata,
    p_external_updated_at: input.product.externalUpdatedAt,
    p_actor_user_id: input.actorUserId,
  });
  if (error || !data) fail('save supplier product', error);
  return String(data);
}

export async function saveSupplierVariant(client: SupabaseClient, input: {
  supplierProductId: string; organizationId: string; variant: import('./types').SupplierVariant; actorUserId: string;
}): Promise<string> {
  const { data, error } = await client.rpc('save_supplier_variant', {
    p_supplier_product_id: input.supplierProductId,
    p_organization_id: input.organizationId,
    p_external_variant_id: input.variant.externalVariantId,
    p_sku: input.variant.sku,
    p_name: input.variant.name,
    p_options: input.variant.options,
    p_cost_minor: input.variant.costMinor,
    p_currency: input.variant.currency,
    p_inventory_quantity: input.variant.inventoryQuantity,
    p_availability: input.variant.availability,
    p_actor_user_id: input.actorUserId,
  });
  if (error || !data) fail('save supplier variant', error);
  return String(data);
}

export async function saveSupplierInventory(client: SupabaseClient, input: {
  supplierVariantId: string; organizationId: string; inventory: import('./types').SupplierInventory; actorUserId: string;
}): Promise<void> {
  const { error } = await client.rpc('save_supplier_inventory', {
    p_supplier_variant_id: input.supplierVariantId,
    p_organization_id: input.organizationId,
    p_quantity: input.inventory.quantity,
    p_availability: input.inventory.availability,
    p_source_updated_at: input.inventory.updatedAt,
    p_actor_user_id: input.actorUserId,
  });
  if (error) fail('save supplier inventory', error);
}

export async function saveSupplierMapping(client: SupabaseClient, input: {
  merchantProductId: string; supplierVariantId: string; organizationId: string; priceRule: unknown;
  autoSyncInventory: boolean; autoSubmitOrders: boolean; actorUserId: string;
}): Promise<void> {
  const { error } = await client.rpc('save_supplier_mapping', {
    p_merchant_product_id: input.merchantProductId,
    p_supplier_variant_id: input.supplierVariantId,
    p_organization_id: input.organizationId,
    p_price_rule: input.priceRule,
    p_auto_sync_inventory: input.autoSyncInventory,
    p_auto_submit_orders: input.autoSubmitOrders,
    p_actor_user_id: input.actorUserId,
  });
  if (error) fail('save supplier mapping', error);
}

export async function deleteSupplierMapping(client: SupabaseClient, input: {
  merchantProductId: string; supplierVariantId: string; organizationId: string; actorUserId: string;
}): Promise<void> {
  const { error } = await client.rpc('delete_supplier_mapping', {
    p_merchant_product_id: input.merchantProductId,
    p_supplier_variant_id: input.supplierVariantId,
    p_organization_id: input.organizationId,
    p_actor_user_id: input.actorUserId,
  });
  if (error) fail('delete supplier mapping', error);
}

export async function recordSupplierOrder(client: SupabaseClient, input: {
  connectionId: string; organizationId: string; orderId: string; externalOrderId: string; status: string;
  trackingNumber?: string | null; trackingUrl?: string | null; carrier?: string | null;
  items: unknown[]; idempotencyKey: string; providerMetadata?: Record<string, unknown>;
  safeError?: string | null; actorUserId: string;
}): Promise<string> {
  const { data, error } = await client.rpc('record_supplier_order', {
    p_connection_id: input.connectionId,
    p_organization_id: input.organizationId,
    p_order_id: input.orderId,
    p_external_order_id: input.externalOrderId,
    p_status: input.status,
    p_tracking_number: input.trackingNumber ?? null,
    p_tracking_url: input.trackingUrl ?? null,
    p_carrier: input.carrier ?? null,
    p_items: input.items,
    p_idempotency_key: input.idempotencyKey,
    p_provider_metadata: input.providerMetadata ?? {},
    p_safe_error: input.safeError ?? null,
    p_actor_user_id: input.actorUserId,
  });
  if (error || !data) fail('record supplier order', error);
  return String(data);
}

export async function updateSupplierOrder(client: SupabaseClient, input: {
  connectionId: string; externalOrderId: string; status: string; trackingNumber?: string | null;
  trackingUrl?: string | null; carrier?: string | null; providerMetadata?: Record<string, unknown>;
  safeError?: string | null; actorUserId: string;
}): Promise<void> {
  const { error } = await client.rpc('update_supplier_order', {
    p_connection_id: input.connectionId,
    p_external_order_id: input.externalOrderId,
    p_status: input.status,
    p_tracking_number: input.trackingNumber ?? null,
    p_tracking_url: input.trackingUrl ?? null,
    p_carrier: input.carrier ?? null,
    p_provider_metadata: input.providerMetadata ?? {},
    p_safe_error: input.safeError ?? null,
    p_actor_user_id: input.actorUserId,
  });
  if (error) fail('update supplier order', error);
}

export async function recordSupplierWebhookEvent(client: SupabaseClient, input: {
  connectionId: string; organizationId: string; eventId: string | null; eventType: string;
  payload: Record<string, unknown>; status: 'received' | 'processed' | 'ignored' | 'failed';
  safeError?: string | null; actorUserId: string | null;
}): Promise<string> {
  const { data, error } = await client.rpc('record_supplier_webhook_event', {
    p_connection_id: input.connectionId,
    p_organization_id: input.organizationId,
    p_event_id: input.eventId,
    p_event_type: input.eventType,
    p_payload: input.payload,
    p_status: input.status,
    p_safe_error: input.safeError ?? null,
    p_actor_user_id: input.actorUserId,
  });
  if (error || !data) fail('record supplier webhook event', error);
  return String(data);
}

export async function markSupplierWebhookProcessed(connectionId: string, eventId: string, status: 'processed' | 'ignored' | 'failed', safeError?: string | null): Promise<void> {
  const client = supplierServiceClient();
  const { error } = await client.rpc('mark_supplier_webhook_processed', {
    p_connection_id: connectionId, p_event_id: eventId, p_status: status, p_safe_error: safeError ?? null,
  });
  if (error) fail('mark supplier webhook processed', error);
}

export async function getDueSupplierSyncs(): Promise<Array<{
  connection_id: string; organization_id: string; provider_key: string; display_name: string;
  supplier_type: string; sync_interval_minutes: number | null; last_sync_at: string | null; settings: Record<string, unknown>;
}>> {
  const client = supplierServiceClient();
  const { data, error } = await client.rpc('get_due_supplier_syncs');
  if (error || !data) return [];
  return Array.isArray(data) ? data as Array<{
    connection_id: string; organization_id: string; provider_key: string; display_name: string;
    supplier_type: string; sync_interval_minutes: number | null; last_sync_at: string | null; settings: Record<string, unknown>;
  }> : [];
}
