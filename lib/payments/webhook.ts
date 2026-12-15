import 'server-only';
import { sha256Hex } from './signature.mjs';
import { paymentServiceClient } from './server-client';
import { getPaymentProvider } from './registry';

export type WebhookOutcome = {
  status: number;
  body: { received: boolean; duplicate?: boolean; processed?: boolean; error?: string };
};

/** Best-effort health record for a rejected delivery; never exposes the payload. */
async function recordRejection(providerCode: 'stripe' | 'sandbox', eventId: string, reason: string, payloadHash: string) {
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

/**
 * Single verified-webhook pipeline. Signature verification happens here (or in
 * the provider adapter) before ANY database state change. Browser redirects and
 * client-side requests never reach this function.
 */
export async function processIncomingWebhook(
  providerCode: string,
  rawBody: string,
  headers: Headers,
): Promise<WebhookOutcome> {
  const adapter = getPaymentProvider(providerCode);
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
    let eventId = '';
    try {
      const parsed = JSON.parse(rawBody) as { id?: unknown };
      if (typeof parsed.id === 'string') eventId = parsed.id;
    } catch {
      // Malformed JSON is an invalid webhook by definition.
    }
    await recordRejection(adapter.code, eventId, 'invalid_provider_signature', payloadHash);
    return { status: 400, body: { received: false, error: 'Invalid webhook signature.' } };
  }

  try {
    const client = paymentServiceClient();
    const { data, error } = await client.rpc('process_payment_webhook', {
      p_provider_code: adapter.code,
      p_provider_event_id: event.eventId,
      p_event_type: event.eventType,
      p_payload: event.payload,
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
