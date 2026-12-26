import 'server-only';
import { createInstalledSupplierAdapter } from './providers';
import { SupplierAuthError, SupplierCapabilityError, SupplierError, safeSupplierError } from './errors';
import { assertFulfillablePaidOrder, requireCapability, supplierFulfilmentIdempotencyKey } from './security';
import { importIdempotencyKey } from './normalization';
import { normalizePriceRule, applyPriceRule } from './mapping';
import { supplierLiveModeAllowed } from './config';
import { getSupplierCatalogEntry } from './catalog';
import {
  getSupplierConnection, loadSupplierCredentials, markSupplierConnectionTested, recordSupplierSyncRun,
  recordSupplierLog, saveSupplierProduct, saveSupplierVariant, saveSupplierInventory,
  recordSupplierOrder, updateSupplierOrder, recordSupplierWebhookEvent,
  saveSupplierSyncCursor, getDueSupplierSyncs,
} from './data';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { PaidOrderForFulfilment, SupplierAdapter, SupplierConnectionSettings } from './types';

export interface SupplierActor {
  userId: string;
  organizationId: string;
  role?: string;
}

export interface SupplierOperationSummary {
  ok: boolean;
  operation: string;
  connectionId: string;
  itemsSeen: number;
  itemsUpdated: number;
  message: string;
  nextCursor?: string | null;
}

function assertManager(actor: SupplierActor, connection: { organization_id: string }): void {
  if (actor.organizationId !== connection.organization_id) throw new SupplierError('Supplier connection is not accessible.');
  if (actor.role && !['owner', 'admin'].includes(actor.role)) {
    throw new SupplierError('Only an owner or admin may run supplier operations.');
  }
}

async function adapterFor(connectionId: string): Promise<{
  adapter: SupplierAdapter;
  credentials: NonNullable<Awaited<ReturnType<typeof loadSupplierCredentials>>>;
}> {
  const credentials = await loadSupplierCredentials(connectionId);
  if (!credentials) throw new SupplierAuthError('Supplier connection credentials are unavailable.');
  if (!credentials.enabled) throw new SupplierAuthError('Supplier connection is disabled.');
  if (credentials.apiMode === 'live' && !supplierLiveModeAllowed()) {
    throw new SupplierAuthError('Live supplier mode is not authorized in this environment.');
  }
  const settings: SupplierConnectionSettings = {
    ...credentials.settings,
    webhookSecret: credentials.webhookSecret,
  };
  const adapter = createInstalledSupplierAdapter(credentials.providerKey, settings);
  await adapter.connect(credentials.credentials);
  return { adapter, credentials };
}

export async function testSupplierConnection(
  client: SupabaseClient,
  input: { connectionId: string; actor: SupplierActor },
): Promise<{ ok: boolean; message: string }> {
  const connection = await getSupplierConnection(client, input.connectionId, input.actor.organizationId);
  if (!connection) throw new SupplierError('Supplier connection not found.');
  assertManager(input.actor, connection);
  const started = Date.now();
  try {
    const { adapter } = await adapterFor(input.connectionId);
    const result = await adapter.testConnection();
    const message = result.ok
      ? (result.message ?? 'Supplier connection verified.')
      : (result.message ?? 'Supplier connection failed.');
    await markSupplierConnectionTested(client, input.connectionId, result.ok, message, input.actor.userId);
    await recordSupplierLog(client, {
      connectionId: input.connectionId, operation: 'connection_test',
      level: result.ok ? 'info' : 'error', message, actorUserId: input.actor.userId,
      metadata: { providerKey: connection.provider_key, elapsedMs: Date.now() - started },
    });
    return { ok: result.ok, message };
  } catch (error) {
    const message = safeSupplierError(error);
    await markSupplierConnectionTested(client, input.connectionId, false, message, input.actor.userId);
    await recordSupplierLog(client, {
      connectionId: input.connectionId, operation: 'connection_test',
      level: 'error', message, actorUserId: input.actor.userId,
      metadata: { providerKey: connection.provider_key },
    });
    return { ok: false, message };
  }
}

export async function importSupplierCatalog(
  client: SupabaseClient,
  input: { connectionId: string; actor: SupplierActor; maxPages?: number },
): Promise<SupplierOperationSummary> {
  const connection = await getSupplierConnection(client, input.connectionId, input.actor.organizationId);
  if (!connection) throw new SupplierError('Supplier connection not found.');
  assertManager(input.actor, connection);
  requireCatalogCapability(connection.provider_key);
  const idempotencyKey = importIdempotencyKey(connection.provider_key, 'catalog_import', [input.connectionId, new Date().toISOString().slice(0, 10)]);
  const { adapter } = await adapterFor(input.connectionId);
  requireCapability(adapter, 'catalogImport');
  let cursor: string | null = null;
  let seen = 0;
  let updated = 0;
  const maxPages = Math.max(1, Math.min(input.maxPages ?? 20, 50));
  try {
    for (let page = 0; page < maxPages; page += 1) {
      const batch = await adapter.importCatalog(cursor);
      for (const product of batch.products) {
        seen += 1;
        const productId = await saveSupplierProduct(client, {
          connectionId: input.connectionId, organizationId: input.actor.organizationId,
          product, actorUserId: input.actor.userId,
        });
        for (const variant of product.variants) {
          await saveSupplierVariant(client, {
            supplierProductId: productId, organizationId: input.actor.organizationId,
            variant, actorUserId: input.actor.userId,
          });
          updated += 1;
        }
      }
      cursor = batch.nextCursor;
      if (!cursor) break;
    }
    await saveSupplierSyncCursor(client, input.connectionId, cursor, input.actor.userId);
    const message = `Imported ${seen} supplier products and ${updated} variants.`;
    await recordSupplierSyncRun(client, {
      connectionId: input.connectionId, operation: 'catalog_import', idempotencyKey,
      status: 'succeeded', itemsSeen: seen, itemsUpdated: updated, attempts: 1, actorUserId: input.actor.userId,
    });
    await recordSupplierLog(client, {
      connectionId: input.connectionId, operation: 'catalog_import', level: 'info',
      message, actorUserId: input.actor.userId,
      metadata: { pages: maxPages, providerKey: connection.provider_key },
    });
    return { ok: true, operation: 'catalog_import', connectionId: input.connectionId, itemsSeen: seen, itemsUpdated: updated, message, nextCursor: cursor };
  } catch (error) {
    const message = safeSupplierError(error);
    await recordSupplierSyncRun(client, {
      connectionId: input.connectionId, operation: 'catalog_import', idempotencyKey,
      status: 'failed', itemsSeen: seen, itemsUpdated: updated, safeError: message, attempts: 1, actorUserId: input.actor.userId,
    });
    await recordSupplierLog(client, {
      connectionId: input.connectionId, operation: 'catalog_import', level: 'error',
      message, actorUserId: input.actor.userId, metadata: { providerKey: connection.provider_key },
    });
    throw new SupplierError(message, { safeMessage: message, retryable: error instanceof SupplierError && error.retryable });
  }
}

function requireCatalogCapability(providerKey: string): void {
  const entry = getSupplierCatalogEntry(providerKey);
  if (!entry) throw new SupplierError('Supplier provider is not available.');
}

export async function syncSupplierInventory(
  client: SupabaseClient,
  input: { connectionId: string; actor: SupplierActor; externalVariantIds?: string[] },
): Promise<SupplierOperationSummary> {
  const connection = await getSupplierConnection(client, input.connectionId, input.actor.organizationId);
  if (!connection) throw new SupplierError('Supplier connection not found.');
  assertManager(input.actor, connection);
  const { adapter } = await adapterFor(input.connectionId);
  requireCapability(adapter, 'inventorySync');

  const variantRows = input.externalVariantIds?.length
    ? await listConnectionVariants(client, input.connectionId, input.externalVariantIds)
    : await listConnectionVariants(client, input.connectionId);
  const ids = variantRows.map((row) => row.external_variant_id);
  const idempotencyKey = importIdempotencyKey(connection.provider_key, 'inventory_sync', [input.connectionId, ...ids.slice(0, 500)]);
  let seen = 0;
  let updated = 0;
  try {
    for (const batch of chunks(ids, 100)) {
      const inventory = await adapter.syncInventory(batch);
      for (const item of inventory) {
        seen += 1;
        const variant = variantRows.find((row) => row.external_variant_id === item.externalVariantId);
        if (!variant) continue;
        await saveSupplierInventory(client, {
          supplierVariantId: variant.id, organizationId: input.actor.organizationId,
          inventory: item, actorUserId: input.actor.userId,
        });
        updated += 1;
      }
    }
    const message = `Synchronized inventory for ${updated} of ${variantRows.length} mapped supplier variants.`;
    await recordSupplierSyncRun(client, {
      connectionId: input.connectionId, operation: 'inventory_sync', idempotencyKey,
      status: 'succeeded', itemsSeen: seen, itemsUpdated: updated, attempts: 1, actorUserId: input.actor.userId,
    });
    return { ok: true, operation: 'inventory_sync', connectionId: input.connectionId, itemsSeen: seen, itemsUpdated: updated, message };
  } catch (error) {
    const message = safeSupplierError(error);
    await recordSupplierSyncRun(client, {
      connectionId: input.connectionId, operation: 'inventory_sync', idempotencyKey,
      status: 'failed', itemsSeen: seen, itemsUpdated: updated, safeError: message, attempts: 1, actorUserId: input.actor.userId,
    });
    await recordSupplierLog(client, {
      connectionId: input.connectionId, operation: 'inventory_sync', level: 'error',
      message, actorUserId: input.actor.userId, metadata: { providerKey: connection.provider_key },
    });
    throw new SupplierError(message, { safeMessage: message, retryable: error instanceof SupplierError && error.retryable });
  }
}

async function listConnectionVariants(client: SupabaseClient, connectionId: string, externalIds: string[] = []): Promise<Array<{ id: string; external_variant_id: string }>> {
  let query = client.from('supplier_variants')
    .select('id,external_variant_id')
    .eq('organization_id', (await client.from('supplier_connections').select('organization_id').eq('id', connectionId).single()).data?.organization_id)
    .limit(5000);
  if (externalIds.length) query = query.in('external_variant_id', externalIds.slice(0, 500));
  const { data, error } = await query;
  if (error) throw new SupplierError('Unable to load supplier variants.');
  return (data ?? []).map((row) => ({ id: String(row.id), external_variant_id: String(row.external_variant_id) }));
}

function chunks<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size));
  return result;
}

export interface SupplierOrderSubmission {
  connectionId: string;
  orderId: string;
  externalOrderId: string;
  status: string;
  trackingNumber: string | null;
  trackingUrl: string | null;
}

export async function submitSupplierOrder(
  client: SupabaseClient,
  input: { connectionId: string; orderId: string; actor: SupplierActor },
): Promise<SupplierOrderSubmission> {
  const connection = await getSupplierConnection(client, input.connectionId, input.actor.organizationId);
  if (!connection) throw new SupplierError('Supplier connection not found.');
  assertManager(input.actor, connection);
  const { adapter, credentials } = await adapterFor(input.connectionId);
  requireCapability(adapter, 'orderSubmission');

  const order = await loadFulfilableOrder(client, input.orderId, input.actor.organizationId);
  assertFulfillablePaidOrder(order);
  const items = await loadOrderItemsForSupplier(client, input.orderId, input.actor.organizationId, input.connectionId);
  if (!items.length) throw new SupplierError('No mapped supplier variants are available for this order.');
  const address = await loadOrderShippingAddress(client, input.orderId);
  const idempotencyKey = supplierFulfilmentIdempotencyKey(input.orderId, input.connectionId);
  const orderInput = {
    idempotencyKey,
    externalOrderReference: order.order_number,
    currency: order.currency,
    items: items.map((item) => ({ externalVariantId: item.external_variant_id, quantity: item.quantity, unitPriceMinor: item.unit_price_minor })),
    shippingAddress: address,
  };
  try {
    const submitted = await adapter.createOrder(orderInput);
    await recordSupplierOrder(client, {
      connectionId: input.connectionId, organizationId: input.actor.organizationId, orderId: input.orderId,
      externalOrderId: submitted.externalOrderId, status: submitted.status,
      trackingNumber: submitted.trackingNumber, trackingUrl: submitted.trackingUrl,
      carrier: typeof submitted.providerMetadata.carrier === 'string' ? submitted.providerMetadata.carrier : null,
      items: items.map((item) => ({ merchantVariantId: item.variant_id, externalVariantId: item.external_variant_id, quantity: item.quantity, unitPriceMinor: item.unit_price_minor })),
      idempotencyKey, providerMetadata: submitted.providerMetadata, actorUserId: input.actor.userId,
    });
    await recordSupplierSyncRun(client, {
      connectionId: input.connectionId, operation: 'order_submit', idempotencyKey,
      status: 'succeeded', itemsSeen: items.length, itemsUpdated: 1, attempts: 1, actorUserId: input.actor.userId,
    });
    await recordSupplierLog(client, {
      connectionId: input.connectionId, operation: 'order_submit', level: 'info',
      message: `Submitted order ${order.order_number} to ${credentials.providerKey} as ${submitted.externalOrderId}.`,
      actorUserId: input.actor.userId,
      metadata: { externalOrderId: submitted.externalOrderId, status: submitted.status },
    });
    return {
      connectionId: input.connectionId,
      orderId: input.orderId,
      externalOrderId: submitted.externalOrderId,
      status: submitted.status,
      trackingNumber: submitted.trackingNumber,
      trackingUrl: submitted.trackingUrl,
    };
  } catch (error) {
    const message = safeSupplierError(error);
    await recordSupplierSyncRun(client, {
      connectionId: input.connectionId, operation: 'order_submit', idempotencyKey,
      status: 'failed', itemsSeen: items.length, itemsUpdated: 0, safeError: message, attempts: 1, actorUserId: input.actor.userId,
    });
    await recordSupplierLog(client, {
      connectionId: input.connectionId, operation: 'order_submit', level: 'error',
      message, actorUserId: input.actor.userId, metadata: { providerKey: credentials.providerKey },
    });
    throw new SupplierError(message, { safeMessage: message, retryable: error instanceof SupplierError && error.retryable });
  }
}

async function loadFulfilableOrder(client: SupabaseClient, orderId: string, organizationId: string): Promise<PaidOrderForFulfilment & { order_number: string; currency: string }> {
  const { data, error } = await client.from('orders')
    .select('id,organization_id,payment_status,order_status,payment_verified_at,currency,order_number')
    .eq('id', orderId).eq('organization_id', organizationId).maybeSingle();
  if (error || !data) throw new SupplierError('Order not found.');
  const { data: refunds, error: refundError } = await client.from('payment_transactions')
    .select('amount_minor').eq('order_id', orderId).eq('transaction_type', 'refund').eq('status', 'succeeded');
  if (refundError) throw new SupplierError('Unable to verify order refund state.');
  const { data: payments } = await client.from('payment_transactions')
    .select('amount_minor').eq('order_id', orderId).eq('transaction_type', 'payment').eq('status', 'succeeded');
  const refunded = (refunds ?? []).reduce((sum, row) => sum + Number(row.amount_minor), 0);
  const paid = (payments ?? []).reduce((sum, row) => sum + Number(row.amount_minor), 0);
  const fullyRefunded = paid > 0 && refunded >= paid;
  return {
    id: String(data.id),
    organizationId: String(data.organization_id),
    paymentStatus: fullyRefunded ? 'refunded' : (data.payment_status as PaidOrderForFulfilment['paymentStatus']),
    orderStatus: data.order_status as PaidOrderForFulfilment['orderStatus'],
    paymentVerifiedAt: data.payment_verified_at ? String(data.payment_verified_at) : null,
    refundVerifiedAt: fullyRefunded ? new Date().toISOString() : null,
    order_number: String(data.order_number),
    currency: String(data.currency),
  };
}

async function loadOrderItemsForSupplier(
  client: SupabaseClient,
  orderId: string,
  organizationId: string,
  connectionId: string,
): Promise<Array<{ variant_id: string | null; external_variant_id: string; quantity: number; unit_price_minor: number }>> {
  const { data, error } = await client.from('order_items')
    .select('variant_id,quantity,unit_price_minor')
    .eq('order_id', orderId).eq('organization_id', organizationId);
  if (error || !data) throw new SupplierError('Unable to load order items.');
  const { data: mappings, error: mappingError } = await client.from('supplier_product_mappings')
    .select('merchant_product_id,supplier_variant_id')
    .eq('organization_id', organizationId);
  if (mappingError) throw new SupplierError('Unable to load supplier mappings.');
  const { data: supplierVariants, error: variantError } = await client.from('supplier_variants')
    .select('id,external_variant_id,connection_id')
    .eq('organization_id', organizationId)
    .eq('connection_id', connectionId);
  if (variantError) throw new SupplierError('Unable to load supplier variants.');
  const allowed = new Map(supplierVariants.map((row) => [String(row.id), String(row.external_variant_id)]));
  const result: Array<{ variant_id: string | null; external_variant_id: string; quantity: number; unit_price_minor: number }> = [];
  for (const item of data) {
    if (!item.variant_id) continue;
    const mapping = mappings.find((row) => String(row.merchant_product_id) === String(item.variant_id));
    if (!mapping) continue;
    const external = allowed.get(String(mapping.supplier_variant_id));
    if (!external) continue;
    result.push({
      variant_id: String(item.variant_id),
      external_variant_id: external,
      quantity: Number(item.quantity),
      unit_price_minor: Number(item.unit_price_minor),
    });
  }
  return result;
}

async function loadOrderShippingAddress(client: SupabaseClient, orderId: string): Promise<Record<string, string>> {
  const { data, error } = await client.from('order_customer_snapshots')
    .select('shipping_address_snapshot')
    .eq('order_id', orderId)
    .maybeSingle();
  if (error) {
    // RLS blocks staff; owner/admin receives the snapshot.
    throw new SupplierError('Shipping address is not accessible for this order.');
  }
  if (!data || !data.shipping_address_snapshot || typeof data.shipping_address_snapshot !== 'object') {
    throw new SupplierError('The order has no shipping address snapshot.');
  }
  return data.shipping_address_snapshot as Record<string, string>;
}

export async function syncSupplierOrder(
  client: SupabaseClient,
  input: { connectionId: string; externalOrderId: string; actor: SupplierActor },
): Promise<SupplierOrderSubmission | null> {
  const connection = await getSupplierConnection(client, input.connectionId, input.actor.organizationId);
  if (!connection) throw new SupplierError('Supplier connection not found.');
  assertManager(input.actor, connection);
  const { adapter } = await adapterFor(input.connectionId);
  requireCapability(adapter, 'orderTracking');
  const order = await adapter.getOrder(input.externalOrderId);
  if (!order) return null;
  await updateSupplierOrder(client, {
    connectionId: input.connectionId, externalOrderId: input.externalOrderId, status: order.status,
    trackingNumber: order.trackingNumber, trackingUrl: order.trackingUrl,
    carrier: typeof order.providerMetadata.carrier === 'string' ? order.providerMetadata.carrier : null,
    providerMetadata: order.providerMetadata, actorUserId: input.actor.userId,
  });
  await recordSupplierSyncRun(client, {
    connectionId: input.connectionId, operation: 'order_sync',
    idempotencyKey: importIdempotencyKey(connection.provider_key, 'order_sync', [input.externalOrderId]),
    status: 'succeeded', itemsSeen: 1, itemsUpdated: 1, attempts: 1, actorUserId: input.actor.userId,
  });
  return {
    connectionId: input.connectionId, orderId: '', externalOrderId: order.externalOrderId,
    status: order.status, trackingNumber: order.trackingNumber, trackingUrl: order.trackingUrl,
  };
}

export async function cancelSupplierOrder(
  client: SupabaseClient,
  input: { connectionId: string; externalOrderId: string; actor: SupplierActor },
): Promise<SupplierOrderSubmission | null> {
  const connection = await getSupplierConnection(client, input.connectionId, input.actor.organizationId);
  if (!connection) throw new SupplierError('Supplier connection not found.');
  assertManager(input.actor, connection);
  const { adapter } = await adapterFor(input.connectionId);
  requireCapability(adapter, 'orderCancellation');
  if (!adapter.cancelOrder) throw new SupplierCapabilityError('This supplier does not support order cancellation.');
  const cancelled = await adapter.cancelOrder(input.externalOrderId);
  await updateSupplierOrder(client, {
    connectionId: input.connectionId, externalOrderId: input.externalOrderId, status: cancelled.status,
    trackingNumber: cancelled.trackingNumber, trackingUrl: cancelled.trackingUrl,
    providerMetadata: cancelled.providerMetadata, actorUserId: input.actor.userId,
  });
  await recordSupplierLog(client, {
    connectionId: input.connectionId, operation: 'order_sync', level: 'info',
    message: `Supplier order ${input.externalOrderId} was cancelled.`, actorUserId: input.actor.userId,
    metadata: { externalOrderId: input.externalOrderId },
  });
  return {
    connectionId: input.connectionId, orderId: '', externalOrderId: cancelled.externalOrderId,
    status: cancelled.status, trackingNumber: cancelled.trackingNumber, trackingUrl: cancelled.trackingUrl,
  };
}

export interface SupplierWebhookOutcome {
  accepted: boolean;
  eventId: string;
  eventType: string;
  status: 'processed' | 'ignored' | 'failed';
  message: string;
}

export async function processSupplierWebhook(
  client: SupabaseClient,
  input: { connectionId: string; organizationId: string; request: Request; actorUserId?: string | null },
): Promise<SupplierWebhookOutcome> {
  const connection = await getSupplierConnection(client, input.connectionId, input.organizationId);
  if (!connection) return { accepted: false, eventId: '', eventType: 'unknown', status: 'failed', message: 'Supplier connection not found.' };
  const { adapter } = await adapterFor(input.connectionId);
  requireCapability(adapter, 'webhooks');
  if (!adapter.handleWebhook) throw new SupplierCapabilityError('This supplier does not support webhooks.');
  let result: { accepted: boolean; eventId: string; eventType?: string };
  try {
    result = await adapter.handleWebhook(input.request);
  } catch (error) {
    const message = safeSupplierError(error);
    await recordSupplierWebhookEvent(client, {
      connectionId: input.connectionId, organizationId: input.organizationId,
      eventId: null, eventType: 'webhook_error', payload: {}, status: 'failed',
      safeError: message, actorUserId: input.actorUserId ?? null,
    });
    return { accepted: false, eventId: '', eventType: 'webhook_error', status: 'failed', message };
  }
  const eventId = result.eventId?.trim() || `supplier-${Date.now()}`;
  const eventType = result.eventType?.trim() || 'unknown';
  await recordSupplierWebhookEvent(client, {
    connectionId: input.connectionId, organizationId: input.organizationId,
    eventId, eventType, payload: {}, status: 'received', actorUserId: input.actorUserId ?? null,
  });
  // Provider-specific state updates are intentionally out of scope here; the
  // event is durably recorded and surfaced to the merchant for review.
  await recordSupplierLog(client, {
    connectionId: input.connectionId, operation: 'webhook', level: 'info',
    message: `Accepted supplier webhook ${eventType} (${eventId}).`,
    actorUserId: input.actorUserId ?? '',
    metadata: { eventId, eventType },
  });
  return { accepted: true, eventId, eventType, status: 'processed', message: 'Webhook accepted.' };
}

/** Scheduled sync driver. Uses the service-role RPC that returns due connections. */
export async function runScheduledSupplierSyncs(): Promise<{ processed: number; ok: number; failed: number }> {
  const due = await getDueSupplierSyncs();
  let ok = 0;
  let failed = 0;
  for (const connection of due) {
    try {
      const client = (await import('./server-client')).supplierServiceClient();
      const owner = await client.from('organization_members').select('user_id').eq('organization_id', connection.organization_id).eq('role', 'owner').limit(1).maybeSingle();
      const actor: SupplierActor = { userId: String(owner.data?.user_id ?? ''), organizationId: connection.organization_id };
      if (!actor.userId) throw new SupplierError('No organization owner is available for scheduled supplier synchronization.');
      await importSupplierCatalog(client, { connectionId: connection.connection_id, actor, maxPages: 1 });
      ok += 1;
    } catch {
      failed += 1;
    }
  }
  return { processed: due.length, ok, failed };
}

export function supplierPriceRuleFrom(settings: Record<string, unknown>): ReturnType<typeof normalizePriceRule> {
  const raw = settings.priceRule ?? settings.price_rule ?? {};
  return normalizePriceRule(raw);
}

export function supplierPriceFor(settings: Record<string, unknown>, costMinor: number | null, currency: string | null): { priceMinor: number | null; currency: string | null } {
  return applyPriceRule({ costMinor, currency }, supplierPriceRuleFrom(settings));
}
