import 'server-only';
import { randomUUID } from 'node:crypto';
import { canonicalPaymentOrigin, getStripeSecretKey, getStripeWebhookSecret } from '../config';
import { verifySignedWebhook } from '../signature.mjs';
import type { CreatedPaymentSession, PaymentProviderAdapter, PaymentSessionRequest, RefundRequest, VerifiedWebhookEvent } from '../types';

const STRIPE_API = 'https://api.stripe.com/v1';

/**
 * Stripe Checkout adapter. It is a real integration path, but it is only usable
 * when STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET are configured server-side.
 * No live payment is claimed or simulated when credentials are absent.
 */
export const stripeProvider: PaymentProviderAdapter = {
  code: 'stripe',
  label: 'Stripe Checkout',
  isConfigured: () => Boolean(getStripeSecretKey() && getStripeWebhookSecret()),
  configurationReason: () => {
    if (!getStripeSecretKey() || !getStripeWebhookSecret()) return 'Set STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET in the server environment.';
    return null;
  },

  async verifyWebhook(rawBody: string, headers: Headers): Promise<VerifiedWebhookEvent | null> {
    const secret = getStripeWebhookSecret();
    if (!secret) return null;
    const result = verifySignedWebhook({ secret, header: headers.get('stripe-signature'), rawBody });
    if (!result.ok) return null;
    try {
      const payload = JSON.parse(rawBody) as Record<string, unknown>;
      const eventId = typeof payload.id === 'string' ? payload.id.trim() : '';
      const eventType = typeof payload.type === 'string' ? payload.type.trim() : '';
      if (!eventId || !eventType || eventId.length > 255 || eventType.length > 120) return null;
      return { eventId, eventType, payload };
    } catch {
      return null;
    }
  },

  async createSession(request: PaymentSessionRequest): Promise<CreatedPaymentSession> {
    const secret = getStripeSecretKey();
    const origin = canonicalPaymentOrigin();
    if (!secret) throw new Error('Stripe is not configured.');
    if (!origin) throw new Error('A canonical site origin is required for payment redirects.');
    if (!Number.isSafeInteger(request.amountMinor) || request.amountMinor <= 0) throw new Error('Invalid payment amount.');
    if (!/^[A-Z]{3}$/.test(request.currency)) throw new Error('Invalid payment currency.');

    const body = new URLSearchParams({
      mode: 'payment',
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': request.currency.toLowerCase(),
      'line_items[0][price_data][unit_amount]': String(request.amountMinor),
      'line_items[0][price_data][product_data][name]': `VENDORA order ${request.orderNumber ?? request.paymentSessionId.slice(0, 8)}`,
      success_url: `${origin}/checkout/${request.checkoutToken}/return?provider=stripe`,
      cancel_url: `${origin}/checkout/${request.checkoutToken}?cancelled=1`,
      client_reference_id: request.paymentSessionId,
      'metadata[payment_session_id]': request.paymentSessionId,
      'metadata[vendora_idempotency]': randomUUID(),
      'payment_intent_data[metadata][payment_session_id]': request.paymentSessionId,
    });

    const response = await fetch(`${STRIPE_API}/checkout/sessions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      cache: 'no-store',
    });
    if (!response.ok) throw new Error('The payment provider could not create a checkout session.');
    const created = await response.json() as { id?: string; url?: string; payment_intent?: string | null };
    if (!created.id || !created.url || !created.url.startsWith('https://')) {
      throw new Error('The payment provider returned an incomplete session.');
    }
    return {
      providerSessionId: created.id,
      checkoutUrl: created.url,
      providerPaymentIntentId: typeof created.payment_intent === 'string' ? created.payment_intent : null,
    };
  },

  async createRefund(request: RefundRequest): Promise<{ providerRefundId: string }> {
    const secret = getStripeSecretKey();
    if (!secret) throw new Error('Stripe is not configured.');
    if (!request.paymentIntentId) throw new Error('A verified payment intent is required for a refund.');
    const body = new URLSearchParams({
      payment_intent: request.paymentIntentId,
      amount: String(request.amountMinor),
      'metadata[refund_id]': request.refundId,
    });
    const response = await fetch(`${STRIPE_API}/refunds`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      cache: 'no-store',
    });
    if (!response.ok) throw new Error('The payment provider could not create the refund.');
    const created = await response.json() as { id?: string };
    if (!created.id) throw new Error('The payment provider returned an incomplete refund.');
    return { providerRefundId: created.id };
  },
};
