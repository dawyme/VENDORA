import 'server-only';
import { canonicalPaymentOrigin } from '../config';
import { requireCredential } from '../credentials';
import { decimalToMinor, minorToDecimal } from '../money.mjs';
import type {
  AdapterContext,
  CreatedPaymentSession,
  PaymentProviderAdapter,
  PaymentSessionRequest,
  RefundRequest,
  VerifiedWebhookEvent,
} from '../types';

function isPayPalCertUrl(value: string): boolean {
  if (value.length > 500) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && (url.hostname === 'paypal.com' || url.hostname.endsWith('.paypal.com'));
  } catch {
    return false;
  }
}

function apiBase(context: AdapterContext): string {
  const environment = (context.credentials?.environment ?? (context.mode === 'live' ? 'live' : 'sandbox')).toLowerCase();
  return environment === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
}

async function accessToken(context: AdapterContext): Promise<string> {
  const clientId = requireCredential(context.credentials, 'clientId');
  const clientSecret = requireCredential(context.credentials, 'clientSecret');
  const response = await fetch(`${apiBase(context)}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`, 'utf8').toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('PayPal OAuth token request failed.');
  const token = await response.json() as { access_token?: string };
  if (!token.access_token) throw new Error('PayPal OAuth token response was incomplete.');
  return token.access_token;
}

function canonicalEventType(eventType: string, resource: Record<string, unknown>): string | null {
  const upper = eventType.toUpperCase();
  if (upper.includes('CAPTURE.COMPLETED') || upper.includes('ORDER.COMPLETED') || upper.includes('PAYMENT.COMPLETED')) return 'payment.succeeded';
  if (upper.includes('CAPTURE.DENIED') || upper.includes('CAPTURE.DECLINED') || upper.includes('ORDER.DENIED') || upper.includes('PAYMENT.FAILED')) return 'payment.failed';
  if (upper.includes('REFUND') || upper.includes('REFUNDED')) return 'refund.succeeded';
  if (typeof resource.status === 'string') {
    const status = resource.status.toUpperCase();
    if (['COMPLETED', 'CAPTURED', 'APPROVED', 'PAID', 'SUCCESS'].includes(status)) return 'payment.succeeded';
    if (['FAILED', 'DECLINED', 'DENIED', 'CANCELLED', 'EXPIRED'].includes(status)) return 'payment.failed';
  }
  return null;
}

function normalizedObject(payload: Record<string, unknown>, eventType: string): Record<string, unknown> {
  const resource = (payload.resource && typeof payload.resource === 'object')
    ? payload.resource as Record<string, unknown>
    : payload;
  const amount = (resource.amount && typeof resource.amount === 'object')
    ? resource.amount as Record<string, unknown>
    : resource;
  const currency = String(amount.currency_code ?? amount.currency ?? resource.currency_code ?? resource.currency ?? '').toUpperCase();
  const amountValue = amount.value ?? amount.total ?? amount.amount ?? resource.amount_total ?? resource.amount;
  const amountMinor = currency ? decimalToMinor(amountValue, currency) : null;
  const purchaseUnit = Array.isArray(resource.purchase_units) && resource.purchase_units[0] && typeof resource.purchase_units[0] === 'object'
    ? resource.purchase_units[0] as Record<string, unknown>
    : {};
  const metadata = (resource.metadata && typeof resource.metadata === 'object')
    ? resource.metadata as Record<string, unknown>
    : {};
  const paymentSessionId = String(
    metadata.payment_session_id ?? resource.custom_id ?? purchaseUnit.custom_id ?? resource.merchant_reference_id ?? '',
  );
  const providerRefundId = String(resource.id ?? payload.id ?? '');
  const canonical = canonicalEventType(eventType, resource);
  const refundId = String(metadata.refund_id ?? (canonical?.startsWith('refund') ? resource.custom_id : '') ?? '');
  return {
    id: providerRefundId,
    amount_total: amountMinor,
    currency: currency.toLowerCase(),
    payment_intent: providerRefundId,
    metadata: {
      ...metadata,
      payment_session_id: paymentSessionId,
      refund_id: refundId,
      provider_refund_id: providerRefundId,
      connection_id: '',
      wallet_code: '',
      flow_type: '',
      provider_mode: '',
    },
  };
}

/**
 * PayPal Orders v2 adapter. A real integration path, but only usable with an
 * encrypted merchant-specific REST app and webhook ID. Buyer approval URLs are
 * never treated as payment proof; only a verified PayPal webhook can mark paid.
 */
export function makePayPalAdapter(context: AdapterContext = {}): PaymentProviderAdapter {
  const webhookId = context.credentials?.webhookId ?? null;
  return {
    code: context.credentials?.providerCodeOverride ?? 'paypal',
    label: 'PayPal / PayPal Wallet',
    isConfigured: () => Boolean(context.credentials?.clientId && context.credentials?.clientSecret && webhookId),
    configurationReason: () => {
      if (!context.credentials?.clientId || !context.credentials?.clientSecret) return 'Save encrypted PayPal REST client credentials for this merchant.';
      if (!webhookId) return 'Save the PayPal webhook ID so notifications can be verified.';
      return null;
    },
    verifyWebhook: async (rawBody: string, headers: Headers): Promise<VerifiedWebhookEvent | null> => {
      if (!webhookId || !context.credentials?.clientId || !context.credentials?.clientSecret) return null;
      let payload: Record<string, unknown>;
      try { payload = JSON.parse(rawBody) as Record<string, unknown>; } catch { return null; }
      const eventId = typeof payload.id === 'string' ? payload.id.trim() : '';
      const eventType = typeof payload.event_type === 'string' ? payload.event_type.trim() : '';
      if (!eventId || !eventType) return null;
      const certUrl = headers.get('paypal-cert-url') ?? '';
      const transmissionTime = headers.get('paypal-transmission-time') ?? '';
      if (!isPayPalCertUrl(certUrl) || Number.isNaN(Date.parse(transmissionTime))) return null;
      const verification = {
        auth_algo: headers.get('paypal-auth-algo') ?? '',
        cert_url: certUrl,
        transmission_id: headers.get('paypal-transmission-id') ?? '',
        transmission_sig: headers.get('paypal-transmission-sig') ?? '',
        transmission_time: transmissionTime,
        webhook_id: webhookId,
        webhook_event: payload,
      };
      if (Object.values(verification).some((value) => typeof value === 'string' && value.length === 0)) return null;
      try {
        const token = await accessToken(context);
        const response = await fetch(`${apiBase(context)}/v1/notifications/verify-webhook-signature`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(verification),
          cache: 'no-store',
        });
        if (!response.ok) return null;
        const result = await response.json() as { verification_status?: string };
        if (result.verification_status !== 'SUCCESS') return null;
      } catch {
        return null;
      }
      const resource = (payload.resource && typeof payload.resource === 'object') ? payload.resource as Record<string, unknown> : payload;
      const canonical = canonicalEventType(eventType, resource);
      if (!canonical) return { eventId, eventType: 'payment.pending', payload: { ...payload, data: { object: normalizedObject(payload, eventType) } }, connectionId: context.connectionId ?? null };
      return {
        eventId,
        eventType: canonical,
        payload: { ...payload, data: { object: normalizedObject(payload, eventType) } },
        connectionId: context.connectionId ?? null,
      };
    },
    createSession: async (request: PaymentSessionRequest): Promise<CreatedPaymentSession> => {
      const origin = canonicalPaymentOrigin();
      if (!origin) throw new Error('A canonical site origin is required for payment redirects.');
      if (!context.credentials?.clientId || !context.credentials?.clientSecret) throw new Error('PayPal is not configured.');
      if (!Number.isSafeInteger(request.amountMinor) || request.amountMinor <= 0) throw new Error('Invalid payment amount.');
      const token = await accessToken(context);
      const body = {
        intent: 'CAPTURE',
        purchase_units: [{
          custom_id: request.paymentSessionId,
          invoice_id: request.paymentSessionId.slice(0, 36),
          amount: { currency_code: request.currency.toUpperCase(), value: minorToDecimal(request.amountMinor, request.currency) },
        }],
        application_context: {
          return_url: `${origin}/checkout/${request.checkoutToken}/return?provider=paypal`,
          cancel_url: `${origin}/checkout/${request.checkoutToken}?cancelled=1`,
          user_action: 'PAY_NOW',
        },
      };
      const response = await fetch(`${apiBase(context)}/v2/checkout/orders`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'PayPal-Request-Id': request.paymentSessionId,
        },
        body: JSON.stringify(body),
        cache: 'no-store',
      });
      if (!response.ok) throw new Error('PayPal could not create an order.');
      const created = await response.json() as { id?: string; links?: Array<{ rel?: string; href?: string }> };
      const approval = created.links?.find((link) => link.rel === 'approve' || link.rel === 'payer-action');
      if (!created.id || !approval?.href || !approval.href.startsWith('https://')) throw new Error('PayPal returned an incomplete order.');
      return { providerSessionId: created.id, checkoutUrl: approval.href, providerPaymentIntentId: null };
    },
    captureApprovedOrder: async (providerOrderId: string): Promise<{ captured: boolean }> => {
      if (!context.credentials?.clientId || !context.credentials?.clientSecret) throw new Error('PayPal is not configured.');
      if (!/^[A-Za-z0-9-]{8,64}$/.test(providerOrderId)) throw new Error('Invalid PayPal order reference.');
      const token = await accessToken(context);
      const response = await fetch(`${apiBase(context)}/v2/checkout/orders/${encodeURIComponent(providerOrderId)}/capture`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'PayPal-Request-Id': `capture-${providerOrderId}` },
        body: '{}',
        cache: 'no-store',
      });
      if (response.ok) return { captured: true };
      const detail = await response.json().catch(() => null) as { details?: Array<{ issue?: string }> } | null;
      if (response.status === 422 && detail?.details?.some((item) => item.issue === 'ORDER_ALREADY_CAPTURED')) return { captured: false };
      if (response.status === 422 && detail?.details?.some((item) => item.issue === 'ORDER_NOT_APPROVED')) throw new Error('PayPal has not approved this order yet.');
      const issue = detail?.details?.[0]?.issue;
      throw new Error(typeof issue === 'string' && /^[A-Z0-9_]{3,64}$/.test(issue) ? `PayPal capture failed: ${issue}` : `PayPal capture failed (HTTP ${response.status}).`);
    },
    createRefund: async (request: RefundRequest): Promise<{ providerRefundId: string }> => {
      if (!context.credentials?.clientId || !context.credentials?.clientSecret) throw new Error('PayPal is not configured.');
      if (!request.paymentIntentId) throw new Error('A verified PayPal capture ID is required for a refund.');
      const token = await accessToken(context);
      const body = {
        amount: { currency_code: request.currency.toUpperCase(), value: minorToDecimal(request.amountMinor, request.currency) },
        custom_id: request.refundId,
      };
      const response = await fetch(`${apiBase(context)}/v2/payments/captures/${encodeURIComponent(request.paymentIntentId)}/refund`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'PayPal-Request-Id': request.refundId,
        },
        body: JSON.stringify(body),
        cache: 'no-store',
      });
      if (!response.ok) throw new Error('PayPal could not create the refund.');
      const created = await response.json() as { id?: string };
      if (!created.id) throw new Error('PayPal returned an incomplete refund.');
      return { providerRefundId: created.id };
    },
    testConnection: async () => {
      try {
        await accessToken(context);
        return { ok: true, message: 'PayPal sandbox OAuth credentials accepted. No payment was created.' };
      } catch {
        return { ok: false, message: 'PayPal OAuth credentials were not accepted.' };
      }
    },
  };
}
