import 'server-only';
import { sha256Hex } from './signature.mjs';
import { paymentServiceClient } from './server-client';
import { resolvePaymentAdapter } from './registry';
import type { PaymentProviderAdapter } from './types';

export type WebhookOutcome = {
  status: number;
  body: { received: boolean; duplicate?: boolean; processed?: boolean; error?: string };
};

export type IncomingWebhookOptions = {
  connectionId?: string | null;
  webhookPath?: string;
  walletCode?: string | null;
  flowType?: string | null;
  providerMode?: string | null;
};

/** Best-effort health record for a rejected delivery; never exposes the payload. */
async function recordRejection(providerCode: string, eventId: string, reason: string, payloadHash: string) {
  try {
    const client = paymentServiceClient();
    await client.rpc('record_payment_webhook_rejection', {
      p_provider_code: providerCode,
      p_provider_event_id: eventId.slice(0, 255),
      p_reason: reason.slice(0, 200),
      p_payload_hash: payloadHash,
    });
  } catch {
    // Health logging must never turn a rejected webhook into a successful one.
  }
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

function eventIdFromRawBody(rawBody: string): string {
  try {
    const parsed = JSON.parse(rawBody) as Record<string, unknown>;
    for (const key of ['id', 'event_id', 'eventId', 'notification_id', 'pspReference']) {
      const value = parsed[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
  } catch {
    // Malformed JSON is an invalid webhook by definition.
  }
  return '';
}

/** Read metadata from a signature-verified provider payload before enrichment. */
function verifiedMetadata(payload: Record<string, unknown>): Record<string, unknown> {
  const data = asObject(payload.data);
  const hasDataObject = Object.prototype.hasOwnProperty.call(payload, 'data');
  const object = hasDataObject ? asObject(data.object) : payload;
  return asObject(object.metadata ?? payload.metadata);
}

/**
 * Add request-scoped connection metadata AFTER signature verification. The
 * payload hash is always computed from the untouched raw body. The SQL layer
 * uses this metadata only to enrich immutable ledger rows; it never trusts a
 * browser redirect or unsigned callback.
 */
function enrichPayload(payload: Record<string, unknown>, options: IncomingWebhookOptions): Record<string, unknown> {
  const clone = structuredClone(payload);
  const data = asObject(clone.data);
  const hasDataObject = Object.prototype.hasOwnProperty.call(clone, 'data');
  const object = hasDataObject ? asObject(data.object) : clone;
  const metadata = asObject(object.metadata);
  metadata.connection_id = options.connectionId ?? '';
  metadata.wallet_code = options.walletCode ?? '';
  metadata.flow_type = options.flowType ?? '';
  metadata.provider_mode = options.providerMode ?? '';
  object.metadata = metadata;
  if (hasDataObject) {
    data.object = object;
    clone.data = data;
  }
  return clone;
}

/**
 * Single verified-webhook pipeline. Signature verification happens here (or in
 * the provider adapter) before ANY database state change. Browser redirects and
 * client-side requests never reach this function.
 */
export async function processIncomingWebhook(
  providerCode: string,
  rawBody: string,
  headers: Headers,
  options: IncomingWebhookOptions = {},
): Promise<WebhookOutcome> {
  let adapter: PaymentProviderAdapter | null = null;
  try {
    adapter = await resolvePaymentAdapter({
      code: providerCode,
      connectionId: options.connectionId,
      webhookPath: options.webhookPath,
    });
  } catch {
    adapter = null;
  }
  if (!adapter) return { status: 404, body: { received: false, error: 'Unknown provider.' } };
  if (!adapter.isConfigured()) {
    return { status: 503, body: { received: false, error: 'Payment webhooks are not configured.' } };
  }
  if (rawBody.length > 1_000_000) {
    return { status: 413, body: { received: false, error: 'Webhook payload too large.' } };
  }

  const payloadHash = sha256Hex(rawBody);
  const event = await adapter.verifyWebhook(rawBody, headers);
  if (!event) {
    await recordRejection(adapter.code, eventIdFromRawBody(rawBody), 'invalid_provider_signature', payloadHash);
    return { status: 400, body: { received: false, error: 'Invalid webhook signature.' } };
  }

  try {
    const client = paymentServiceClient();
    const signedMetadata = verifiedMetadata(event.payload);
    const payload = enrichPayload(event.payload, {
      connectionId: options.connectionId ?? event.connectionId ?? firstString(signedMetadata.connection_id),
      webhookPath: options.webhookPath,
      walletCode: firstString(signedMetadata.wallet_code) ?? options.walletCode ?? null,
      flowType: firstString(signedMetadata.flow_type) ?? options.flowType ?? null,
      providerMode: firstString(signedMetadata.provider_mode) ?? options.providerMode ?? null,
    });
    const { data, error } = await client.rpc('process_payment_webhook', {
      p_provider_code: adapter.code,
      p_provider_event_id: event.eventId,
      p_event_type: event.eventType,
      p_payload: payload,
      p_payload_hash: payloadHash,
      p_signature_verified: true,
    });
    if (error) {
      console.error('[payments] webhook processing failed', { provider: adapter.code, code: error.code });
      return { status: 500, body: { received: false, error: 'Webhook could not be processed.' } };
    }
    const result = (data ?? {}) as { duplicate?: boolean; processed?: boolean };
    return {
      status: 200,
      body: { received: true, duplicate: result.duplicate === true, processed: result.processed === true },
    };
  } catch {
    console.error('[payments] webhook processing credentials unavailable', { provider: adapter.code });
    return { status: 503, body: { received: false, error: 'Webhook processing is unavailable.' } };
  }
}
