import 'server-only';
import { decimalToMinor } from '../money.mjs';
import {
  verifyAdyenHmac,
  verifyAuthorizeNetHmac,
  verifyNuveiDigest,
  verifyRapydHmac,
  verifyRawHmac,
  verifySignedWebhook,
} from '../signature.mjs';
import type {
  AdapterContext,
  CreatedPaymentSession,
  PaymentProviderAdapter,
  PaymentSessionRequest,
  RefundRequest,
  VerifiedWebhookEvent,
} from '../types';

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

function canonicalEventType(rawType: string, status: string): string {
  const upper = rawType.toUpperCase();
  const statusUpper = status.toUpperCase();
  if (['PAYMENT.SUCCEEDED', 'PAYMENT.CAPTURED', 'WALLET.PAYMENT.SUCCEEDED', 'QR.PAYMENT.SUCCEEDED', 'BANK.PAYMENT.SUCCEEDED'].includes(upper)) return upper.toLowerCase();
  if (['PAYMENT.FAILED', 'PAYMENT.EXPIRED', 'PAYMENT.CANCELLED', 'WALLET.PAYMENT.FAILED'].includes(upper)) return upper.toLowerCase();
  if (upper.includes('REFUND') && (upper.includes('SUCCEED') || upper.includes('COMPLETED') || upper.includes('APPROVED'))) return 'refund.succeeded';
  if (upper.includes('SUCCESS') || upper.includes('CAPTURE') || upper.includes('AUTHORISATION') || upper.includes('APPROVED') || upper.includes('COMPLETED') || upper.includes('PAID')) return 'payment.succeeded';
  if (upper.includes('FAIL') || upper.includes('DECLINE') || upper.includes('DENIED') || upper.includes('CANCEL') || upper.includes('EXPIRED') || upper.includes('REJECT')) return 'payment.failed';
  if (['SUCCEEDED', 'COMPLETED', 'CAPTURED', 'APPROVED', 'PAID', 'SUCCESS', 'AUTHORISED', 'AUTHORIZED'].includes(statusUpper)) return 'payment.succeeded';
  if (['FAILED', 'DECLINED', 'DENIED', 'CANCELLED', 'EXPIRED', 'REJECTED', 'ERROR'].includes(statusUpper)) return 'payment.failed';
  if (upper.includes('PENDING') || statusUpper.includes('PENDING')) return 'payment.pending';
  // Unknown provider-specific event: ignore rather than invent a paid state.
  return 'payment.pending';
}

function normalizedObject(payload: Record<string, unknown>, connectionId?: string): Record<string, unknown> {
  const data = asObject(payload.data);
  const object = asObject(data.object ?? payload.resource ?? payload.notification ?? payload);
  const amount = asObject(object.amount ?? object.amount_details ?? object);
  const currency = firstString(object.currency, amount.currency, amount.currency_code, object.currency_code).toUpperCase();
  const rawAmount = object.amount_minor ?? object.amount_total ?? amount.value ?? amount.total ?? amount.amount ?? object.amount;
  const amountMinor = typeof rawAmount === 'number' && Number.isSafeInteger(rawAmount) && !object.amount_is_decimal
    ? rawAmount
    : decimalToMinor(rawAmount, currency);
  const metadata = asObject(object.metadata ?? payload.metadata);
  const paymentSessionId = firstString(
    metadata.payment_session_id, object.custom_id, object.merchant_reference,
    object.merchantReference, object.merchantTransactionId, object.order_id,
    object.reference, object.client_reference_id, payload.custom_id,
  );
  const providerRefundId = firstString(
    metadata.provider_refund_id, object.refund_id, object.id, payload.id,
  );
  const providerIntent = firstString(
    object.payment_intent, object.payment_intent_id, object.capture_id,
    object.transaction_id, object.payment_id, object.id,
  );
  return {
    id: firstString(object.id, object.payment_id, object.transaction_id, payload.id),
    amount_total: amountMinor,
    currency: currency.toLowerCase(),
    payment_intent: providerIntent,
    metadata: {
      ...metadata,
      payment_session_id: paymentSessionId,
      refund_id: metadata.refund_id ?? '',
      provider_refund_id: providerRefundId,
      connection_id: connectionId ?? metadata.connection_id ?? '',
      wallet_code: metadata.wallet_code ?? '',
      flow_type: metadata.flow_type ?? '',
      provider_mode: metadata.provider_mode ?? '',
    },
  };
}

function eventIdFrom(payload: Record<string, unknown>): string {
  return firstString(
    payload.id, payload.event_id, payload.eventId, payload.notification_id,
    payload.webhook_id, payload.pspReference, payload.notificationId,
  );
}

function rawEventType(payload: Record<string, unknown>): string {
  return firstString(payload.event_type, payload.eventType, payload.type, payload.eventCode, payload.event, payload.event_code);
}

function statusFrom(payload: Record<string, unknown>): string {
  const object = asObject(asObject(payload.data).object ?? payload.resource ?? payload);
  const result = asObject(object.result ?? payload.result);
  return firstString(object.status, result.status, payload.status, object.transaction_status, payload.payment_status);
}

function header(headers: Headers, ...names: string[]): string | null {
  for (const name of names) {
    const value = headers.get(name);
    if (value) return value;
  }
  return null;
}

function verifyProfile(profile: string, rawBody: string, headers: Headers, context: AdapterContext, payload: Record<string, unknown>): boolean {
  const secret = context.webhookSecret ?? context.credentials?.webhookSecret ?? null;
  const credentials = context.credentials ?? {};
  switch (profile) {
    case 'stripe_hmac_timestamp': {
      const signature = header(headers, credentials.signatureHeader ?? 'stripe-signature', 'fygaro-signature', 'x-vendora-signature');
      return Boolean(secret) && verifySignedWebhook({ secret, header: signature, rawBody }).ok;
    }
    case 'hmac_sha256_hex_raw': {
      const signature = header(headers, credentials.signatureHeader ?? 'cko-signature', 'x-signature', 'x-hub-signature', 'x-webhook-signature');
      return verifyRawHmac({ secret, signature, rawBody, algorithm: 'sha256', encoding: 'hex', prefix: 'sha256=' });
    }
    case 'hmac_sha256_base64_raw': {
      const signature = header(headers, credentials.signatureHeader ?? 'x-webhook-signature', 'x-signature', 'x-hub-signature', 'cko-signature');
      return verifyRawHmac({ secret, signature, rawBody, algorithm: 'sha256', encoding: 'base64', prefix: 'sha256=' });
    }
    case 'adyen_hmac': {
      const notification = Array.isArray(payload.notificationItems)
        ? asObject(asObject((payload.notificationItems as unknown[])[0]).NotificationRequestItem)
        : asObject(payload.NotificationRequestItem ?? payload);
      const additional = asObject(notification.additionalData);
      const signature = firstString(additional.hmacSignature, header(headers, 'x-adyen-hmac', 'hmac-signature') ?? '');
      return verifyAdyenHmac({ hexKey: credentials.hmacKey ?? secret, signature, item: notification });
    }
    case 'rapyd_hmac': {
      return verifyRapydHmac({
        secretKey: credentials.secretKey ?? secret,
        accessKey: credentials.accessKey,
        urlPath: context.webhookPath ?? credentials.webhookPath ?? `/api/payments/webhook/${context.credentials?.providerCodeOverride ?? 'rapyd'}`,
        salt: header(headers, 'salt', 'x-rapyd-salt'),
        timestamp: header(headers, 'timestamp', 'x-rapyd-timestamp'),
        signature: header(headers, 'signature', 'x-rapyd-signature'),
        rawBody,
      });
    }
    case 'nuvei_checksum': {
      return verifyNuveiDigest({
        secret,
        signature: header(headers, 'x-authentication-digest'),
        timestamp: header(headers, 'x-authentication-timestamp'),
        rawBody,
      });
    }
    case 'authorizenet_hmac': {
      return verifyAuthorizeNetHmac({
        signatureKey: credentials.signatureKey ?? secret,
        signature: header(headers, 'x-anet-signature', 'x-ANET-signature'),
        rawBody,
      });
    }
    default:
      return false;
  }
}

function configured(profile: string, context: AdapterContext): boolean {
  const secret = context.webhookSecret ?? context.credentials?.webhookSecret ?? null;
  const credentials = context.credentials ?? {};
  switch (profile) {
    case 'adyen_hmac': return Boolean(credentials.hmacKey ?? secret);
    case 'rapyd_hmac': return Boolean((credentials.secretKey ?? secret) && credentials.accessKey);
    case 'authorizenet_hmac': return Boolean(credentials.signatureKey ?? secret);
    default: return Boolean(secret);
  }
}

/**
 * Generic verified-webhook adapter for documented HMAC profiles. It does not
 * invent a checkout API: providers without a merchant-authorized session profile
 * can receive and normalize signed notifications only. No browser callback or
 * unsigned event can mark an order paid.
 */
export function makeGenericProviderAdapter(
  code: string,
  entry: { name: string; webhookProfile: string; sessionProfile: string; docsUrl: string; dependencies: string },
  context: AdapterContext = {},
): PaymentProviderAdapter {
  const profile = entry.webhookProfile;
  return {
    code,
    label: entry.name,
    isConfigured: () => profile !== 'none' && configured(profile, context),
    configurationReason: () => {
      if (profile === 'none') return 'No server-verifiable webhook profile is available for this provider.';
      if (!configured(profile, context)) return `Save the encrypted ${code} webhook signing credentials for this merchant.`;
      if (entry.sessionProfile === 'none') return `Signed webhook verification is configured. ${entry.dependencies}`;
      return null;
    },
    verifyWebhook: async (rawBody: string, headers: Headers): Promise<VerifiedWebhookEvent | null> => {
      if (!configured(profile, context)) return null;
      let payload: Record<string, unknown>;
      try { payload = JSON.parse(rawBody) as Record<string, unknown>; } catch { return null; }
      if (!verifyProfile(profile, rawBody, headers, context, payload)) return null;
      const eventId = eventIdFrom(payload);
      const rawType = rawEventType(payload);
      if (!eventId || !rawType) return null;
      const eventType = canonicalEventType(rawType, statusFrom(payload));
      return {
        eventId,
        eventType,
        payload: { ...payload, data: { object: normalizedObject(payload, context.connectionId) } },
        connectionId: context.connectionId ?? null,
      };
    },
    createSession: async (request: PaymentSessionRequest): Promise<CreatedPaymentSession> => {
      throw new Error(`No authorized checkout-session API is implemented for ${entry.name} (session ${request.paymentSessionId}). Provider approval/API access is required.`);
    },
    createRefund: async (request: RefundRequest): Promise<{ providerRefundId: string }> => {
      throw new Error(`No authorized refund API is implemented for ${entry.name} (refund ${request.refundId}). Use the provider portal or complete the commercial integration.`);
    },
    testConnection: async () => {
      if (!configured(profile, context)) return { ok: false, message: 'Webhook signing credentials are not configured.' };
      return { ok: true, message: `${entry.name} webhook signature profile is configured. No payment was created and no order was marked paid.` };
    },
  };
}
