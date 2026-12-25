import { NextResponse, type NextRequest } from 'next/server';
import { createHash } from 'node:crypto';
import { decimalToMinor } from '@/lib/payments/money.mjs';
import { paymentServiceClient } from '@/lib/payments/server-client';
import { verifyPayPalSubscriptionWebhook } from '@/lib/billing/paypal-subscriptions';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function subscriptionReference(resource: Record<string, unknown>): string | null {
  const supplementary = object(resource.supplementary_data);
  const related = object(supplementary.related_ids);
  for (const value of [resource.billing_agreement_id, resource.subscription_id, related.subscription_id, resource.id]) {
    if (typeof value === 'string' && /^[A-Z0-9-]{5,80}$/i.test(value)) return value;
  }
  return null;
}

export async function POST(request: NextRequest) {
  let rawBody: string;
  try { rawBody = await request.text(); } catch {
    return NextResponse.json({ received: false }, { status: 400 });
  }
  if (rawBody.length > 1_000_000) return NextResponse.json({ received: false }, { status: 413 });
  try {
    const event = await verifyPayPalSubscriptionWebhook(rawBody, request.headers);
    if (!event) return NextResponse.json({ received: false, error: 'Webhook signature verification failed.' }, { status: 400 });
    const eventId = String(event.id ?? '');
    const eventType = String(event.event_type ?? '');
    const resource = object(event.resource);
    const subscriptionId = subscriptionReference(resource);
    if (!eventId || !eventType || !subscriptionId) return NextResponse.json({ received: false, error: 'Subscription event is incomplete.' }, { status: 400 });
    const amountObject = object(resource.amount);
    const amount = object(amountObject.amount);
    const currency = String(amount.currency_code ?? amountObject.currency_code ?? amount.currency ?? amountObject.currency ?? '').toUpperCase();
    const decimal = amount.value ?? amountObject.total ?? amountObject.value ?? resource.amount_total;
    const amountMinor = currency ? decimalToMinor(decimal, currency) : null;
    const transactionId = typeof resource.id === 'string' ? resource.id : '';
    const payloadHash = createHash('sha256').update(rawBody, 'utf8').digest('hex');
    const service = paymentServiceClient();
    if (eventType === 'BILLING.SUBSCRIPTION.UPDATED') {
      const externalPlanId = typeof resource.plan_id === 'string' ? resource.plan_id : '';
      if (!externalPlanId || externalPlanId.length > 255) return NextResponse.json({ received: false, error: 'Plan update is incomplete.' }, { status: 400 });
      const { data, error } = await service.rpc('process_subscription_plan_update', {
        p_provider_code: 'paypal', p_event_id: eventId, p_external_subscription_id: subscriptionId,
        p_external_plan_id: externalPlanId, p_payload_hash: payloadHash, p_signature_verified: true,
      });
      if (error) {
        console.error('[billing] verified plan update rejected', { code: error.code });
        return NextResponse.json({ received: false, error: 'Subscription plan change could not be applied.' }, { status: 500 });
      }
      const result = object(data);
      return NextResponse.json({ received: true, duplicate: result.duplicate === true, processed: result.processed === true }, {
        status: 200, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
      });
    }
    const { data, error } = await service.rpc('process_subscription_billing_webhook', {
      p_provider_code: 'paypal', p_event_id: eventId, p_event_type: eventType,
      p_subscription_id: subscriptionId, p_transaction_id: transactionId,
      p_amount_minor: amountMinor, p_currency: currency || null,
      p_payload_hash: payloadHash, p_signature_verified: true,
    });
    if (error) {
      console.error('[billing] verified subscription notification rejected', { code: error.code, eventType });
      return NextResponse.json({ received: false, error: 'Subscription event could not be applied.' }, { status: 500 });
    }
    const result = object(data);
    return NextResponse.json({ received: true, duplicate: result.duplicate === true, processed: result.processed === true }, {
      status: 200, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
    });
  } catch {
    console.error('[billing] subscription webhook verification service unavailable');
    return NextResponse.json({ received: false, error: 'Subscription webhook processing is unavailable.' }, { status: 503 });
  }
}
