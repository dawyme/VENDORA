'use server';

import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireMerchant } from '@/lib/merchant';
import { isUuid, parsePriceToMinor, sanitizeNextError } from '@/lib/commerce/format';
import { parseFulfilmentItems, parseRefundAmount } from '@/lib/payments/validation';
import { resolvePaymentAdapter } from '@/lib/payments/registry';
import { getCatalogEntry, isKnownProviderCode } from '@/lib/payments/catalog';
import { liveProviderModeAllowed } from '@/lib/payments/config';
import { credentialHint, encryptEnvelope, isCredentialEncryptionConfigured } from '@/lib/payments/credentials.mjs';
import { paymentServiceClient } from '@/lib/payments/server-client';
import { buildSandboxRefundEvent } from '@/lib/payments/providers/sandbox';
import { processIncomingWebhook } from '@/lib/payments/webhook';
import type { PaymentProviderAdapter } from '@/lib/payments/types';

function field(form: FormData, key: string): string {
  return String(form.get(key) ?? '').trim();
}

function redirectWith(path: string, message: string, kind: 'message' | 'saved' = 'message'): never {
  const sep = path.includes('?') ? '&' : '?';
  redirect(`${path}${sep}${kind}=${encodeURIComponent(message)}`);
}

function assertManager(role: string, backPath: string) {
  if (role !== 'owner' && role !== 'admin') {
    redirectWith(backPath, 'Only a workspace owner or admin can perform this action.');
  }
}

function revalidateCommerce() {
  for (const path of [
    '/dashboard', '/dashboard/orders', '/dashboard/payments', '/dashboard/refunds',
    '/dashboard/fulfilment', '/dashboard/finance', '/dashboard/shipping', '/dashboard/inventory', '/admin/providers',
  ]) revalidatePath(path);
}

export async function savePaymentProviderConfigAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const backPath = '/dashboard/payments';
  assertManager(role, backPath);
  const providerCode = field(form, 'provider_code');
  const mode = field(form, 'mode');
  const enabled = form.getAll('enabled').includes('true');
  const displayName = field(form, 'display_name') || 'Online payment';
  const currencies = field(form, 'currencies').split(',').map((value) => value.trim().toUpperCase()).filter(Boolean);

  const catalogEntry = getCatalogEntry(providerCode);
  if (!isKnownProviderCode(providerCode) || !catalogEntry || !['disabled', 'test', 'live'].includes(mode)) {
    redirectWith(backPath, 'Select a valid provider and mode.');
  }
  if (mode === 'live' && (!liveProviderModeAllowed() || catalogEntry.integrationStatus !== 'live_and_verified')) {
    redirectWith(backPath, 'Live mode requires an Admin Provider Directory status of Live and verified plus server-side authorization.');
  }
  if (currencies.length < 1 || currencies.length > 20 || currencies.some((code) => !/^[A-Z]{3}$/.test(code))) {
    redirectWith(backPath, 'Enter 1–20 three-letter ISO currency codes separated by commas.');
  }
  const { error } = await client.rpc('save_payment_provider_config', {
    p_organization_id: organizationId,
    p_provider_code: providerCode,
    p_mode: mode,
    p_enabled: enabled,
    p_display_name: displayName,
    p_supported_currencies: currencies,
  });
  if (error) redirectWith(backPath, sanitizeNextError(error, 'Could not save the payment provider configuration.'));
  revalidateCommerce();
  redirectWith(backPath, `Payment provider ${providerCode} updated.`, 'saved');
}

export async function saveShippingConfigurationAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const backPath = '/dashboard/shipping';
  assertManager(role, backPath);
  const storeId = field(form, 'store_id');
  if (!isUuid(storeId)) redirectWith(backPath, 'Select a valid store.');
  const handlingDays = Number.parseInt(field(form, 'handling_days') || '1', 10);
  const currency = field(form, 'currency').toUpperCase() || 'USD';
  const originAddress = {
    line1: field(form, 'line1'),
    line2: field(form, 'line2'),
    city: field(form, 'city'),
    region: field(form, 'region'),
    postal_code: field(form, 'postal_code'),
    country: field(form, 'country'),
  };
  const address: Record<string, string> = {};
  for (const [key, value] of Object.entries(originAddress)) {
    if (value.length > 160) redirectWith(backPath, 'Origin address fields must be 160 characters or fewer.');
    if (value) address[key] = value;
  }
  const { error } = await client.rpc('save_shipping_configuration', {
    p_organization_id: organizationId,
    p_store_id: storeId,
    p_origin_address: address,
    p_handling_days: handlingDays,
    p_default_currency: currency,
    p_notes: field(form, 'notes'),
  });
  if (error) redirectWith(backPath, sanitizeNextError(error, 'Could not save shipping configuration.'));
  revalidateCommerce();
  redirectWith(backPath, 'Shipping configuration saved.', 'saved');
}

export async function saveShippingMethodAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const backPath = '/dashboard/shipping';
  assertManager(role, backPath);
  const storeId = field(form, 'store_id');
  const methodId = field(form, 'method_id') || null;
  if (!isUuid(storeId) || (methodId && !isUuid(methodId))) redirectWith(backPath, 'Select a valid store and method.');
  const rate = parsePriceToMinor(field(form, 'rate') || '0', { allowEmpty: true });
  if (!rate.ok) redirectWith(backPath, rate.error);
  const daysMin = Number.parseInt(field(form, 'estimated_days_min') || '1', 10);
  const daysMax = Number.parseInt(field(form, 'estimated_days_max') || '5', 10);
  const position = Number.parseInt(field(form, 'position') || '0', 10);

  const { error } = await client.rpc('save_shipping_method', {
    p_organization_id: organizationId,
    p_store_id: storeId,
    p_method_id: methodId,
    p_code: field(form, 'code'),
    p_name: field(form, 'name'),
    p_description: field(form, 'description'),
    p_rate_minor: rate.value ?? 0,
    p_currency: field(form, 'currency').toUpperCase() || 'USD',
    p_estimated_days_min: daysMin,
    p_estimated_days_max: daysMax,
    p_active: form.getAll('active').includes('true'),
    p_position: position,
  });
  if (error) redirectWith(backPath, sanitizeNextError(error, 'Could not save the shipping method.'));
  revalidateCommerce();
  redirectWith(backPath, methodId ? 'Shipping method updated.' : 'Shipping method added.', 'saved');
}

export async function createRefundAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const orderId = field(form, 'order_id');
  const reviewFlagId = field(form, 'review_flag_id') || null;
  const backPath = reviewFlagId && isUuid(orderId) ? `/dashboard/orders/${orderId}` : '/dashboard/refunds';
  assertManager(role, backPath);
  if (!isUuid(orderId) || (reviewFlagId && !isUuid(reviewFlagId))) redirectWith(backPath, 'Select a valid paid order.');
  const rawAmountMinor = field(form, 'amount_minor');
  const amountMinor = Number(rawAmountMinor);
  const amount = rawAmountMinor
    ? /^\d+$/.test(rawAmountMinor) && Number.isSafeInteger(amountMinor) && amountMinor > 0
      ? { ok: true as const, value: amountMinor }
      : { ok: false as const, error: 'Enter a valid refund amount.' }
    : parseRefundAmount(field(form, 'amount'));
  if (!amount.ok) redirectWith(backPath, amount.error);
  const reason = field(form, 'reason');
  const idempotencyKey = field(form, 'idempotency_key') || `refund-${randomUUID()}`;

  const { data, error } = reviewFlagId
    ? await client.rpc('refund_payment_review_flag', {
        p_review_flag_id: reviewFlagId,
        p_amount_minor: amount.value,
        p_reason: reason,
        p_idempotency_key: idempotencyKey,
      })
    : await client.rpc('create_refund', {
        p_organization_id: organizationId,
        p_order_id: orderId,
        p_amount_minor: amount.value,
        p_reason: reason,
        p_idempotency_key: idempotencyKey,
      });
  if (error || !data || typeof data !== 'object') {
    redirectWith(backPath, sanitizeNextError(error, 'Could not create the refund.'));
  }

  const refund = data as {
    refund_id: string;
    status: string;
    amount_minor: number;
    currency: string;
    provider_code: string;
    provider_payment_intent_id: string | null;
    connection_id: string | null;
    replayed?: boolean;
    review_status?: string;
  };
  if (refund.replayed) {
    revalidateCommerce();
    revalidatePath(backPath);
    if (refund.status === 'failed' || refund.status === 'cancelled') {
      redirectWith(backPath, `Existing refund is ${refund.status}. Submit a new refund request with a fresh idempotency key.`);
    }
    redirectWith(backPath, refund.review_status === 'resolved'
      ? 'The existing refund already resolved this payment review.'
      : 'Existing refund returned (duplicate submission prevented).', 'saved');
  }

  let adapter: PaymentProviderAdapter | null = null;
  try {
    adapter = await resolvePaymentAdapter({ code: refund.provider_code, connectionId: refund.connection_id });
  } catch {
    adapter = null;
  }
  if (!adapter || !adapter.isConfigured() || !refund.provider_payment_intent_id) {
    await client.rpc('set_refund_status', {
      p_organization_id: organizationId,
      p_refund_id: refund.refund_id,
      p_to_status: 'failed',
      p_note: 'Payment provider is not configured for refunds',
    });
    revalidateCommerce();
    redirectWith(backPath, 'Refund was not submitted: the payment provider is not configured. The request was marked failed.');
  }

  try {
    const providerRefund = await adapter.createRefund({
      refundId: refund.refund_id,
      paymentIntentId: refund.provider_payment_intent_id,
      amountMinor: refund.amount_minor,
      currency: refund.currency,
    });
    const service = paymentServiceClient();
    const { error: attachError } = await service.rpc('attach_refund_provider_reference', {
      p_refund_id: refund.refund_id,
      p_provider_refund_id: providerRefund.providerRefundId,
    });
    if (attachError) throw new Error('Could not attach the provider refund reference.');

    if (adapter.code === 'sandbox') {
      const signed = buildSandboxRefundEvent({
        refundId: refund.refund_id,
        providerRefundId: providerRefund.providerRefundId,
        amountMinor: refund.amount_minor,
        currency: refund.currency,
      });
      const outcome = await processIncomingWebhook('sandbox', signed.rawBody, new Headers({
        'content-type': 'application/json',
        'x-vendora-signature': signed.header,
      }));
      if (outcome.status !== 200) throw new Error('Sandbox refund webhook could not be processed.');
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('NEXT_REDIRECT')) throw error;
    await client.rpc('set_refund_status', {
      p_organization_id: organizationId,
      p_refund_id: refund.refund_id,
      p_to_status: 'failed',
      p_note: 'Provider refund request failed',
    });
    revalidateCommerce();
    redirectWith(backPath, 'The provider could not process the refund. The request was marked failed.');
  }

  revalidateCommerce();
  revalidatePath(backPath);
  redirectWith(backPath, reviewFlagId && adapter.code !== 'sandbox'
    ? 'Refund submitted to the provider. The payment review stays open until a verified webhook confirms it.'
    : adapter.code === 'sandbox'
      ? 'Sandbox refund confirmed by a signed simulated webhook.'
      : 'Refund submitted to the provider. It becomes succeeded only after a verified webhook.', 'saved');
}

export async function setRefundStatusAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const backPath = '/dashboard/refunds';
  assertManager(role, backPath);
  const refundId = field(form, 'refund_id');
  const status = field(form, 'to_status');
  if (!isUuid(refundId) || !['cancelled', 'failed'].includes(status)) redirectWith(backPath, 'Invalid refund status request.');
  const { error } = await client.rpc('set_refund_status', {
    p_organization_id: organizationId,
    p_refund_id: refundId,
    p_to_status: status,
    p_note: field(form, 'note'),
  });
  if (error) redirectWith(backPath, sanitizeNextError(error, 'Could not update the refund.'));
  revalidateCommerce();
  redirectWith(backPath, `Refund marked ${status}.`, 'saved');
}

export async function createFulfilmentAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const orderId = field(form, 'order_id');
  const backPath = isUuid(orderId) ? `/dashboard/orders/${orderId}` : '/dashboard/fulfilment';
  assertManager(role, backPath);
  if (!isUuid(orderId)) redirectWith('/dashboard/fulfilment', 'Select a valid order.');
  const items = parseFulfilmentItems(String(form.get('items_json') ?? '[]'));
  if (!items.ok) redirectWith(backPath, items.error);
  const shippingMethodId = field(form, 'shipping_method_id') || null;
  if (shippingMethodId && !isUuid(shippingMethodId)) redirectWith(backPath, 'Select a valid shipping method.');

  const { data, error } = await client.rpc('create_fulfilment', {
    p_organization_id: organizationId,
    p_order_id: orderId,
    p_items: items.value,
    p_shipping_method_id: shippingMethodId,
    p_carrier: field(form, 'carrier'),
    p_tracking_number: field(form, 'tracking_number'),
    p_note: field(form, 'note'),
    p_idempotency_key: field(form, 'idempotency_key') || `fulfil-${randomUUID()}`,
  });
  if (error) redirectWith(backPath, sanitizeNextError(error, 'Could not create the shipment.'));
  revalidateCommerce();
  const created = data as { replayed?: boolean } | null;
  redirectWith(backPath, created?.replayed ? 'Existing shipment returned (duplicate submission prevented).' : 'Shipment created.', 'saved');
}

export async function updateFulfilmentStatusAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const backPath = '/dashboard/fulfilment';
  assertManager(role, backPath);
  const fulfilmentId = field(form, 'fulfilment_id');
  const toStatus = field(form, 'to_status');
  if (!isUuid(fulfilmentId) || !['packed', 'shipped', 'in_transit', 'delivered', 'cancelled'].includes(toStatus)) {
    redirectWith(backPath, 'Invalid shipment status request.');
  }
  const { error } = await client.rpc('update_fulfilment_status', {
    p_organization_id: organizationId,
    p_fulfilment_id: fulfilmentId,
    p_to_status: toStatus,
    p_note: field(form, 'note'),
  });
  if (error) redirectWith(backPath, sanitizeNextError(error, 'Could not update the shipment status.'));
  revalidateCommerce();
  redirectWith(backPath, `Shipment moved to ${toStatus}.`, 'saved');
}

export async function updateFulfilmentTrackingAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const backPath = '/dashboard/fulfilment';
  assertManager(role, backPath);
  const fulfilmentId = field(form, 'fulfilment_id');
  if (!isUuid(fulfilmentId)) redirectWith(backPath, 'Invalid shipment identifier.');
  const { error } = await client.rpc('update_fulfilment_tracking', {
    p_organization_id: organizationId,
    p_fulfilment_id: fulfilmentId,
    p_carrier: field(form, 'carrier'),
    p_tracking_number: field(form, 'tracking_number'),
    p_tracking_url: field(form, 'tracking_url'),
    p_note: field(form, 'note'),
  });
  if (error) redirectWith(backPath, sanitizeNextError(error, 'Could not update tracking details.'));
  revalidateCommerce();
  redirectWith(backPath, 'Tracking details updated.', 'saved');
}

/** Parse a server-action credential form into a plain string map. Never log values. */
function parseCredentialObject(raw: string): Record<string, string> | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!/^[a-zA-Z][a-zA-Z0-9_.-]{0,59}$/.test(key) || typeof value !== 'string' || !value.trim()) return null;
      result[key] = value.trim();
    }
    return Object.keys(result).length > 0 ? result : null;
  } catch {
    return null;
  }
}

function parseConfigurationObject(raw: string): Record<string, unknown> | null {
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

export async function saveMerchantPaymentPreferencesAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const backPath = '/dashboard/payments';
  assertManager(role, backPath);
  const merchantCountry = field(form, 'merchant_country').toUpperCase();
  const defaultCurrency = field(form, 'default_currency').toUpperCase();
  if (!/^[A-Z]{2}$/.test(merchantCountry) || !/^[A-Z]{3}$/.test(defaultCurrency)) {
    redirectWith(backPath, 'Enter a valid merchant country and default currency.');
  }
  const { error } = await client.rpc('save_merchant_payment_preferences', {
    p_organization_id: organizationId,
    p_merchant_country: merchantCountry,
    p_default_currency: defaultCurrency,
    p_test_mode_enabled: form.getAll('test_mode_enabled').includes('true'),
  });
  if (error) redirectWith(backPath, sanitizeNextError(error, 'Could not save payment preferences.'));
  revalidateCommerce();
  redirectWith(backPath, 'Payment preferences saved.', 'saved');
}

/**
 * Merchant-owned encrypted credentials. The browser submits plaintext only over
 * the server action boundary; it is immediately encrypted and the ciphertext is
 * written through a service-role RPC. No plaintext is stored or displayed.
 */
export async function saveMerchantProviderConnectionAction(form: FormData) {
  const { organizationId, role, user } = await requireMerchant();
  const backPath = '/dashboard/payments';
  assertManager(role, backPath);
  const providerCode = field(form, 'provider_code');
  const mode = field(form, 'mode');
  const enabled = form.getAll('enabled').includes('true');
  const displayName = field(form, 'display_name') || 'Payment provider';
  const currencies = field(form, 'currencies').split(',').map((value) => value.trim().toUpperCase()).filter(Boolean);
  const credentialJson = String(form.get('credential_json') ?? '');
  const webhookSecret = String(form.get('webhook_secret') ?? '');
  const settlementCurrency = field(form, 'settlement_currency').toUpperCase() || '';
  const entry = getCatalogEntry(providerCode);
  if (!entry || !['test', 'live'].includes(mode)) redirectWith(backPath, 'Select a valid provider and mode.');
  if (mode === 'live' && (!liveProviderModeAllowed() || entry.integrationStatus !== 'live_and_verified')) {
    redirectWith(backPath, 'Live mode requires a Live and verified provider plus server-side authorization.');
  }
  if (currencies.length < 1 || currencies.length > 20 || currencies.some((code) => !/^[A-Z]{3}$/.test(code))) {
    redirectWith(backPath, 'Enter 1–20 three-letter ISO currency codes separated by commas.');
  }
  if (!isCredentialEncryptionConfigured()) {
    redirectWith(backPath, 'PAYMENT_CREDENTIALS_ENCRYPTION_KEY must be configured before saving merchant credentials.');
  }
  const credentials = parseCredentialObject(credentialJson);
  if (!credentials || !webhookSecret.trim()) {
    redirectWith(backPath, 'Provide credential JSON and a webhook signing secret. Values are encrypted server-side.');
  }
  const credentialsEncrypted = encryptEnvelope(credentials);
  const webhookSecretEncrypted = encryptEnvelope(webhookSecret.trim());
  const hintSource = Object.values(credentials)[0] ?? '';
  const { error } = await paymentServiceClient().rpc('save_merchant_provider_connection', {
    p_organization_id: organizationId,
    p_provider_code: providerCode,
    p_mode: mode,
    p_enabled: enabled,
    p_display_name: displayName,
    p_currencies: currencies,
    p_credentials_encrypted: credentialsEncrypted,
    p_webhook_secret_encrypted: webhookSecretEncrypted,
    p_credential_hint: credentialHint(hintSource),
    p_webhook_secret_hint: credentialHint(webhookSecret),
    p_settlement_currency: settlementCurrency || null,
    p_actor_user_id: user.id,
  });
  if (error) redirectWith(backPath, sanitizeNextError(error, 'Could not save encrypted provider credentials.'));
  revalidateCommerce();
  redirectWith(backPath, `${entry.name} encrypted connection saved. It is not live until webhook verification succeeds.`, 'saved');
}

/** Non-payment sandbox/connectivity test. Never marks an order paid. */
export async function testMerchantProviderConnectionAction(form: FormData) {
  const { client, organizationId, role, user } = await requireMerchant();
  const backPath = '/dashboard/payments';
  assertManager(role, backPath);
  const connectionId = field(form, 'connection_id');
  if (!isUuid(connectionId)) redirectWith(backPath, 'Select a valid provider connection.');
  const { data: connections, error: connectionsError } = await client.rpc('get_merchant_provider_connections', {
    p_organization_id: organizationId,
  });
  const connection = Array.isArray(connections)
    ? (connections as Array<{ id: string; provider_code: string }>).find((row) => row.id === connectionId)
    : null;
  if (connectionsError || !connection) redirectWith(backPath, 'Select a provider connection owned by this workspace.');
  let ok = false;
  let message = 'No connectivity test is implemented for this provider.';
  try {
    const adapter = await resolvePaymentAdapter({ code: connection.provider_code, connectionId });
    if (adapter?.testConnection) {
      const result = await adapter.testConnection();
      ok = result.ok;
      message = result.message;
    }
  } catch {
    ok = false;
    message = 'Encrypted credentials could not be loaded for this connection.';
  }
  const { error } = await paymentServiceClient().rpc('mark_merchant_provider_connection_tested', {
    p_connection_id: connectionId,
    p_ok: ok,
    p_message: message,
    p_actor_user_id: user.id,
  });
  if (error) redirectWith(backPath, sanitizeNextError(error, 'Could not record the connection test.'));
  revalidateCommerce();
  redirectWith(backPath, message, ok ? 'saved' : 'message');
}

export async function saveMerchantWalletMethodAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const backPath = '/dashboard/payments';
  assertManager(role, backPath);
  const providerCode = field(form, 'provider_code');
  const walletCode = field(form, 'wallet_code');
  const enabled = form.getAll('enabled').includes('true');
  const currencies = field(form, 'currencies').split(',').map((value) => value.trim().toUpperCase()).filter(Boolean);
  const configuration = parseConfigurationObject(String(form.get('configuration_json') ?? ''));
  if (!getCatalogEntry(walletCode)?.isWallet) redirectWith(backPath, 'Select a valid external wallet.');
  if (currencies.length < 1 || currencies.length > 20 || currencies.some((code) => !/^[A-Z]{3}$/.test(code))) {
    redirectWith(backPath, 'Enter 1–20 three-letter ISO currency codes separated by commas.');
  }
  if (configuration === null) redirectWith(backPath, 'Wallet configuration must be a JSON object.');
  const { error } = await client.rpc('save_merchant_wallet_method', {
    p_organization_id: organizationId,
    p_provider_code: providerCode,
    p_wallet_code: walletCode,
    p_enabled: enabled,
    p_currencies: currencies,
    p_configuration: configuration,
  });
  if (error) redirectWith(backPath, sanitizeNextError(error, 'Could not save the wallet method.'));
  revalidateCommerce();
  redirectWith(backPath, 'External wallet method saved.', 'saved');
}
