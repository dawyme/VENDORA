'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireMerchant } from '@/lib/merchant';
import { isUuid, sanitizeNextError } from '@/lib/commerce/format';
import { getSupplierCatalogEntry } from '@/lib/suppliers/catalog';
import { hasSupplierCredentialVault, supplierLiveModeAllowed } from '@/lib/suppliers/config';
import {
  getSupplierConnection, saveSupplierConnection, updateSupplierConnection, deleteSupplierConnection,
  listSupplierConnections,
} from '@/lib/suppliers/data';
import {
  testSupplierConnection, importSupplierCatalog, syncSupplierInventory, submitSupplierOrder,
  syncSupplierOrder, cancelSupplierOrder,
} from '@/lib/suppliers/engine';
import { SupplierError, safeSupplierError } from '@/lib/suppliers/errors';
import { normalizePriceRule } from '@/lib/suppliers/mapping';
import { saveSupplierMapping, deleteSupplierMapping } from '@/lib/suppliers/data';

function field(form: FormData, key: string): string {
  return String(form.get(key) ?? '').trim();
}

function redirectWith(path: string, message: string, kind: 'message' | 'saved' = 'message'): never {
  const sep = path.includes('?') ? '&' : '?';
  redirect(`${path}${sep}${kind}=${encodeURIComponent(message)}`);
}

function assertManager(role: string, backPath: string) {
  if (role !== 'owner' && role !== 'admin') {
    redirectWith(backPath, 'Only a workspace owner or admin can manage suppliers.');
  }
}

function revalidateSuppliers() {
  for (const path of ['/dashboard', '/dashboard/suppliers', '/dashboard/suppliers/marketplace', '/dashboard/products', '/dashboard/orders', '/dashboard/inventory']) {
    revalidatePath(path);
  }
}

function providerEntry(providerKey: string) {
  const entry = getSupplierCatalogEntry(providerKey);
  if (!entry) throw new SupplierError('Supplier provider is not available.');
  return entry;
}

function settingsFromForm(form: FormData): Record<string, string | number | boolean | null> {
  const settings: Record<string, string | number | boolean | null> = {};
  for (const key of ['baseUrl', 'storeId', 'shopId', 'region', 'authType', 'apiKeyHeader', 'apiKeyQueryParam', 'priceRuleMode', 'webhookSecret']) {
    const value = field(form, key);
    if (value) settings[key] = value;
  }
  const multiplier = Number.parseFloat(field(form, 'priceMultiplier'));
  if (Number.isFinite(multiplier) && multiplier >= 0) settings.priceMultiplier = multiplier;
  const markup = Number.parseFloat(field(form, 'priceMarkupMinor'));
  if (Number.isFinite(markup) && markup >= 0) settings.priceMarkupMinor = Math.round(markup);
  const endpoints = ['products', 'product', 'inventory', 'orders', 'order', 'cancel', 'tracking', 'token'];
  for (const endpoint of endpoints) {
    const value = field(form, `endpoint_${endpoint}`);
    if (value) settings[`endpoint_${endpoint}`] = value;
  }
  return settings;
}

export async function connectSupplierAction(form: FormData) {
  const { client, organizationId, role, user } = await requireMerchant();
  const backPath = '/dashboard/suppliers';
  assertManager(role, backPath);
  const providerKey = field(form, 'provider_key').toLowerCase();
  const entry = providerEntry(providerKey);
  if (entry.requiresPartnership && entry.integrationStatus === 'partnership_required') {
    redirectWith(backPath, `${entry.displayName} requires an approved partnership before a connection can be created.`);
  }
  if (!hasSupplierCredentialVault()) {
    redirectWith(backPath, 'The supplier credential vault is not configured on this server. No credentials were stored.');
  }
  const displayName = field(form, 'display_name') || entry.displayName;
  if (displayName.length > 100) redirectWith(backPath, 'Supplier display name must be 100 characters or fewer.');
  const modeRaw = field(form, 'api_mode');
  const apiMode = modeRaw === 'live' || modeRaw === 'test' ? modeRaw : null;
  if (apiMode === 'live' && !supplierLiveModeAllowed()) {
    redirectWith(backPath, 'Live supplier mode is not authorized in this environment.');
  }
  const credentials: Record<string, string> = {};
  for (const fieldDef of entry.credentialFields) {
    const value = field(form, `credential_${fieldDef.key}`);
    if (value) credentials[fieldDef.key] = value;
    if (fieldDef.required && !value) redirectWith(backPath, `${fieldDef.label} is required for ${entry.displayName}.`);
  }
  const webhookSecret = field(form, 'webhook_secret');
  const settings = settingsFromForm(form);
  try {
    await saveSupplierConnection(client, {
      organizationId,
      providerKey,
      displayName,
      supplierType: entry.supplierType,
      credentials,
      apiMode,
      region: field(form, 'region') || entry.regions[0] || null,
      settings,
      actorUserId: user.id,
    });
    if (webhookSecret) {
      const connection = await listSupplierConnections(client, organizationId);
      const saved = connection.find((row) => row.provider_key === providerKey);
      if (saved) {
        await updateSupplierConnection(client, {
          connectionId: saved.id,
          organizationId,
          displayName,
          enabled: false,
          automaticSyncEnabled: false,
          syncIntervalMinutes: null,
          settings,
          webhookSecret,
          apiMode,
          region: field(form, 'region') || entry.regions[0] || null,
          actorUserId: user.id,
        });
      }
    }
  } catch (error) {
    redirectWith(backPath, sanitizeNextError(error as { code?: string; message?: string } | null, safeSupplierError(error)));
  }
  revalidateSuppliers();
  redirectWith(backPath, `${entry.displayName} connection saved. Run a connection test before enabling automation.`, 'saved');
}

export async function updateSupplierConnectionAction(form: FormData) {
  const { client, organizationId, role, user } = await requireMerchant();
  const backPath = '/dashboard/suppliers';
  assertManager(role, backPath);
  const connectionId = field(form, 'connection_id');
  if (!isUuid(connectionId)) redirectWith(backPath, 'Select a valid supplier connection.');
  const existing = await getSupplierConnection(client, connectionId, organizationId);
  if (!existing) redirectWith(backPath, 'Supplier connection not found.');
  const enabled = form.getAll('enabled').includes('true');
  const automaticSyncEnabled = form.getAll('automatic_sync_enabled').includes('true');
  const intervalRaw = field(form, 'sync_interval_minutes');
  const interval = intervalRaw ? Number.parseInt(intervalRaw, 10) : null;
  if (automaticSyncEnabled && (!enabled || !interval || interval < 60 || interval > 10080)) {
    redirectWith(backPath, 'Automatic sync requires an enabled connection and an interval between 60 and 10080 minutes.');
  }
  const credentials: Record<string, string> = {};
  for (const key of ['accessToken', 'apiKey', 'apiSecret', 'email', 'appKey', 'appSecret', 'accessToken']) {
    const value = field(form, `credential_${key}`);
    if (value) credentials[key] = value;
  }
  const webhookSecret = field(form, 'webhook_secret');
  try {
    await updateSupplierConnection(client, {
      connectionId,
      organizationId,
      displayName: field(form, 'display_name') || existing.display_name,
      enabled,
      automaticSyncEnabled,
      syncIntervalMinutes: interval,
      settings: settingsFromForm(form),
      credentials: Object.keys(credentials).length ? credentials : undefined,
      webhookSecret: webhookSecret || undefined,
      apiMode: field(form, 'api_mode') === 'live' || field(form, 'api_mode') === 'test' ? field(form, 'api_mode') as 'test' | 'live' : undefined,
      region: field(form, 'region') || undefined,
      actorUserId: user.id,
    });
  } catch (error) {
    redirectWith(backPath, sanitizeNextError(error as { code?: string; message?: string } | null, safeSupplierError(error)));
  }
  revalidateSuppliers();
  redirectWith(backPath, 'Supplier connection updated.', 'saved');
}

export async function deleteSupplierConnectionAction(form: FormData) {
  const { client, organizationId, role, user } = await requireMerchant();
  const backPath = '/dashboard/suppliers';
  assertManager(role, backPath);
  const connectionId = field(form, 'connection_id');
  if (!isUuid(connectionId)) redirectWith(backPath, 'Select a valid supplier connection.');
  try {
    await deleteSupplierConnection(client, connectionId, organizationId, user.id);
  } catch (error) {
    redirectWith(backPath, sanitizeNextError(error as { code?: string; message?: string } | null, safeSupplierError(error)));
  }
  revalidateSuppliers();
  redirectWith(backPath, 'Supplier connection deleted. Its encrypted credentials were removed.', 'saved');
}

export async function testSupplierConnectionAction(form: FormData) {
  const { client, organizationId, role, user } = await requireMerchant();
  const backPath = '/dashboard/suppliers';
  assertManager(role, backPath);
  const connectionId = field(form, 'connection_id');
  if (!isUuid(connectionId)) redirectWith(backPath, 'Select a valid supplier connection.');
  try {
    const result = await testSupplierConnection(client, { connectionId, actor: { userId: user.id, organizationId, role } });
    redirectWith(backPath, result.message, result.ok ? 'saved' : 'message');
  } catch (error) {
    redirectWith(backPath, safeSupplierError(error));
  }
}

export async function importSupplierCatalogAction(form: FormData) {
  const { client, organizationId, role, user } = await requireMerchant();
  const backPath = '/dashboard/suppliers';
  assertManager(role, backPath);
  const connectionId = field(form, 'connection_id');
  if (!isUuid(connectionId)) redirectWith(backPath, 'Select a valid supplier connection.');
  try {
    const result = await importSupplierCatalog(client, {
      connectionId, actor: { userId: user.id, organizationId, role }, maxPages: 20,
    });
    revalidateSuppliers();
    redirectWith(backPath, result.message, 'saved');
  } catch (error) {
    redirectWith(backPath, safeSupplierError(error));
  }
}

export async function syncSupplierInventoryAction(form: FormData) {
  const { client, organizationId, role, user } = await requireMerchant();
  const backPath = '/dashboard/suppliers';
  assertManager(role, backPath);
  const connectionId = field(form, 'connection_id');
  if (!isUuid(connectionId)) redirectWith(backPath, 'Select a valid supplier connection.');
  try {
    const result = await syncSupplierInventory(client, { connectionId, actor: { userId: user.id, organizationId, role } });
    revalidateSuppliers();
    redirectWith(backPath, result.message, 'saved');
  } catch (error) {
    redirectWith(backPath, safeSupplierError(error));
  }
}

export async function submitSupplierOrderAction(form: FormData) {
  const { client, organizationId, role, user } = await requireMerchant();
  assertManager(role, '/dashboard/orders');
  const connectionId = field(form, 'connection_id');
  const orderId = field(form, 'order_id');
  if (!isUuid(connectionId) || !isUuid(orderId)) redirect('/dashboard/orders?message=Select%20a%20valid%20supplier%20and%20order.');
  try {
    const result = await submitSupplierOrder(client, { connectionId, orderId, actor: { userId: user.id, organizationId, role } });
    revalidateSuppliers();
    redirect(`/dashboard/orders/${orderId}?saved=${encodeURIComponent(`Supplier order ${result.externalOrderId} submitted (${result.status}).`)}`);
  } catch (error) {
    redirect(`/dashboard/orders/${orderId}?message=${encodeURIComponent(safeSupplierError(error))}`);
  }
}

export async function syncSupplierOrderAction(form: FormData) {
  const { client, organizationId, role, user } = await requireMerchant();
  assertManager(role, '/dashboard/orders');
  const connectionId = field(form, 'connection_id');
  const externalOrderId = field(form, 'external_order_id');
  if (!isUuid(connectionId) || !externalOrderId) redirect('/dashboard/orders?message=Select%20a%20valid%20supplier%20order.');
  try {
    const result = await syncSupplierOrder(client, { connectionId, externalOrderId, actor: { userId: user.id, organizationId, role } });
    revalidateSuppliers();
    redirect(`/dashboard/suppliers?saved=${encodeURIComponent(result ? `Supplier order ${result.externalOrderId} is ${result.status}.` : 'Supplier order was not found.')}`);
  } catch (error) {
    redirect(`/dashboard/suppliers?message=${encodeURIComponent(safeSupplierError(error))}`);
  }
}

export async function cancelSupplierOrderAction(form: FormData) {
  const { client, organizationId, role, user } = await requireMerchant();
  assertManager(role, '/dashboard/orders');
  const connectionId = field(form, 'connection_id');
  const externalOrderId = field(form, 'external_order_id');
  if (!isUuid(connectionId) || !externalOrderId) redirect('/dashboard/orders?message=Select%20a%20valid%20supplier%20order.');
  try {
    const result = await cancelSupplierOrder(client, { connectionId, externalOrderId, actor: { userId: user.id, organizationId, role } });
    revalidateSuppliers();
    redirect(`/dashboard/suppliers?saved=${encodeURIComponent(result ? `Supplier order ${result.externalOrderId} cancellation requested.` : 'Supplier order was not found.')}`);
  } catch (error) {
    redirect(`/dashboard/suppliers?message=${encodeURIComponent(safeSupplierError(error))}`);
  }
}

export async function saveSupplierMappingAction(form: FormData) {
  const { client, organizationId, role, user } = await requireMerchant();
  const backPath = '/dashboard/products';
  assertManager(role, backPath);
  const merchantProductId = field(form, 'merchant_product_id');
  const supplierVariantId = field(form, 'supplier_variant_id');
  if (!isUuid(merchantProductId) || !isUuid(supplierVariantId)) {
    redirectWith(backPath, 'Select a valid merchant product and supplier variant.');
  }
  const priceRule = normalizePriceRule({
    mode: field(form, 'price_mode') || 'multiplier',
    multiplier: Number.parseFloat(field(form, 'price_multiplier')) || 1,
    markupMinor: Math.round(Number.parseFloat(field(form, 'price_markup')) || 0),
    currency: field(form, 'price_currency').toUpperCase() || null,
    roundToMinor: 100,
  });
  try {
    await saveSupplierMapping(client, {
      merchantProductId, supplierVariantId, organizationId, priceRule,
      autoSyncInventory: form.getAll('auto_sync_inventory').includes('true'),
      autoSubmitOrders: form.getAll('auto_submit_orders').includes('true'),
      actorUserId: user.id,
    });
  } catch (error) {
    redirectWith(backPath, safeSupplierError(error));
  }
  revalidateSuppliers();
  redirectWith(backPath, 'Supplier mapping saved.', 'saved');
}

export async function deleteSupplierMappingAction(form: FormData) {
  const { client, organizationId, role, user } = await requireMerchant();
  const backPath = '/dashboard/products';
  assertManager(role, backPath);
  const merchantProductId = field(form, 'merchant_product_id');
  const supplierVariantId = field(form, 'supplier_variant_id');
  if (!isUuid(merchantProductId) || !isUuid(supplierVariantId)) {
    redirectWith(backPath, 'Select a valid supplier mapping.');
  }
  try {
    await deleteSupplierMapping(client, { merchantProductId, supplierVariantId, organizationId, actorUserId: user.id });
  } catch (error) {
    redirectWith(backPath, safeSupplierError(error));
  }
  revalidateSuppliers();
  redirectWith(backPath, 'Supplier mapping removed.', 'saved');
}
