'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { supabase } from '@/lib/supabase/server';
import { configuredProviderCodes, getPaymentProvider, isPaymentProviderCode } from '@/lib/payments/registry';
import { isSandboxEnabled } from '@/lib/payments/config';
import { paymentServiceClient } from '@/lib/payments/server-client';
import { buildSandboxPaymentEvent } from '@/lib/payments/providers/sandbox';
import { processIncomingWebhook } from '@/lib/payments/webhook';
import { sha256Hex } from '@/lib/payments/signature.mjs';
import { validateCheckoutInput } from '@/lib/payments/validation';

function field(form: FormData, key: string): string {
  return String(form.get(key) ?? '').trim();
}

function back(token: string, message: string): never {
  redirect(`/checkout/${encodeURIComponent(token)}?message=${encodeURIComponent(message)}`);
}

/** Public, unauthenticated checkout. Prices and totals are recomputed in SQL. */
export async function createCheckoutSessionAction(form: FormData) {
  const storeSlug = field(form, 'store_slug');
  const parsed = validateCheckoutInput({
    storeSlug,
    itemsJson: String(form.get('items_json') ?? '[]'),
    buyerEmail: field(form, 'buyer_email'),
    buyerName: field(form, 'buyer_name'),
    shippingMethodCode: field(form, 'shipping_method_code'),
    providerCode: field(form, 'provider_code'),
    idempotencyKey: field(form, 'idempotency_key'),
    address: {
      line1: field(form, 'line1'),
      line2: field(form, 'line2'),
      city: field(form, 'city'),
      region: field(form, 'region'),
      postal_code: field(form, 'postal_code'),
      country: field(form, 'country'),
    },
  });
  const returnPath = `/s/${encodeURIComponent(storeSlug)}/checkout`;
  if (!parsed.ok) redirect(`${returnPath}?message=${encodeURIComponent(parsed.error)}`);

  if (!isPaymentProviderCode(parsed.data.providerCode) || !configuredProviderCodes().includes(parsed.data.providerCode)) {
    redirect(`${returnPath}?message=${encodeURIComponent('This payment method is not configured for this deployment.')}`);
  }

  const client = await supabase();
  const { data, error } = await client.rpc('create_checkout_session', {
    p_store_slug: parsed.data.storeSlug,
    p_items: parsed.data.items,
    p_buyer_email: parsed.data.buyerEmail,
    p_buyer_name: parsed.data.buyerName,
    p_shipping_address: parsed.data.shippingAddress,
    p_shipping_method_code: parsed.data.shippingMethodCode,
    p_provider_code: parsed.data.providerCode,
    p_idempotency_key: parsed.data.idempotencyKey,
  });

  if (error || !data || typeof data !== 'object' || typeof (data as { checkout_token?: unknown }).checkout_token !== 'string') {
    const message = safeCheckoutError(error?.message);
    redirect(`${returnPath}?message=${encodeURIComponent(message)}`);
  }
  const token = (data as { checkout_token: string }).checkout_token;
  redirect(`/checkout/${encodeURIComponent(token)}`);
}

function safeCheckoutError(message: string | undefined): string {
  const known = [
    'Plan monthly order limit reached',
    'Too many checkout attempts',
    'Insufficient stock for a selected item',
    'One or more selected items are unavailable',
    'Online payments are not enabled for this store',
    'Select an available shipping method',
    'The selected provider does not support this order currency',
    'Shipping method currency does not match the order currency',
    'All items in an order must use the same currency',
    'Idempotency key was already used for a different checkout payload',
  ];
  for (const snippet of known) {
    if (message?.includes(snippet)) return `${snippet}.`;
  }
  return 'We could not start checkout. Check your cart and details, then try again.';
}

/** Create a provider payment session and redirect to the hosted payment page. */
export async function startPaymentAction(form: FormData) {
  const token = field(form, 'checkout_token');
  const providerCode = field(form, 'provider_code');
  if (!/^[0-9a-f]{64}$/.test(token)) redirect('/checkout?message=Invalid+checkout+session');
  if (!isPaymentProviderCode(providerCode)) back(token, 'Select a valid payment method.');

  const client = await supabase();
  const { data, error } = await client.rpc('request_payment_session', {
    p_public_token: token,
    p_provider_code: providerCode,
  });
  if (error || !data || typeof data !== 'object') back(token, 'This checkout is no longer available. Please start again.');

  const session = data as {
    payment_session_id: string;
    amount_minor: number;
    currency: string;
    mode: 'test' | 'live';
  };
  const adapter = getPaymentProvider(providerCode);
  if (!adapter || !adapter.isConfigured()) {
    await failPaymentSession(session.payment_session_id, 'provider_not_configured', 'No verified payment provider is configured.');
    back(token, 'Payments are not configured for this store. No charge was made.');
  }

  try {
    const created = await adapter.createSession({
      paymentSessionId: session.payment_session_id,
      checkoutToken: token,
      amountMinor: session.amount_minor,
      currency: session.currency,
      mode: session.mode,
    });
    const service = paymentServiceClient();
    const { error: attachError } = await service.rpc('attach_payment_provider_session', {
      p_payment_session_id: session.payment_session_id,
      p_provider_session_id: created.providerSessionId,
      p_checkout_url: created.checkoutUrl,
      p_provider_payment_intent_id: created.providerPaymentIntentId ?? null,
    });
    if (attachError) throw new Error('Could not record the provider session.');
    redirect(created.checkoutUrl);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('NEXT_REDIRECT')) throw error;
    await failPaymentSession(session.payment_session_id, 'provider_error', 'The payment provider could not start a session.');
    back(token, 'The payment provider could not start a session. No charge was made.');
  }
}

async function failPaymentSession(paymentSessionId: string, code: string, message: string) {
  try {
    const service = paymentServiceClient();
    await service.rpc('fail_payment_session', {
      p_payment_session_id: paymentSessionId,
      p_failure_code: code,
      p_failure_message: message,
    });
  } catch {
    // The buyer still receives a safe failure message if health logging is unavailable.
  }
}

/**
 * DEV/Preview-only payment simulator. It does NOT mark an order paid from the
 * browser: it creates a server-signed provider webhook and sends it through the
 * exact same HMAC verification + privileged database processing path as Stripe.
 * No real payment occurs and production deployments cannot enable this action.
 */
export async function simulateSandboxPaymentAction(form: FormData) {
  const token = field(form, 'checkout_token');
  const outcome = field(form, 'outcome') === 'failed' ? 'failed' : 'succeeded';
  if (!/^[0-9a-f]{64}$/.test(token)) redirect('/checkout?message=Invalid+checkout+session');
  if (!isSandboxEnabled()) redirect(`/checkout/${token}?message=${encodeURIComponent('The sandbox simulator is disabled.')}`);

  try {
    const service = paymentServiceClient();
    const { data: checkout, error: checkoutError } = await service
      .from('checkout_sessions')
      .select('id, status, provider_code, total_minor, currency')
      .eq('public_token_hash', sha256Hex(token))
      .maybeSingle();
    if (checkoutError || !checkout || checkout.provider_code !== 'sandbox') {
      redirect(`/checkout/${token}?message=${encodeURIComponent('Sandbox checkout not found.')}`);
    }
    const { data: paymentSession, error: sessionError } = await service
      .from('payment_sessions')
      .select('id, provider_session_id, amount_minor, currency, status')
      .eq('checkout_session_id', checkout.id)
      .eq('provider_code', 'sandbox')
      .in('status', ['created', 'pending', 'succeeded'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (sessionError || !paymentSession || !paymentSession.provider_session_id) {
      redirect(`/checkout/${token}/sandbox?message=${encodeURIComponent('Start the sandbox payment first.')}`);
    }

    const signed = buildSandboxPaymentEvent({
      paymentSessionId: paymentSession.id,
      providerSessionId: paymentSession.provider_session_id,
      amountMinor: paymentSession.amount_minor,
      currency: paymentSession.currency,
      eventType: outcome === 'failed' ? 'sandbox.payment.failed' : 'sandbox.payment.succeeded',
    });
    const result = await processIncomingWebhook('sandbox', signed.rawBody, new Headers({
      'content-type': 'application/json',
      'x-vendora-signature': signed.header,
    }));
    if (result.status !== 200) {
      redirect(`/checkout/${token}/sandbox?message=${encodeURIComponent('The simulated webhook could not be processed.')}`);
    }
    revalidatePath('/dashboard/orders');
    revalidatePath('/dashboard/payments');
    redirect(`/checkout/${token}/return?provider=sandbox&simulated=${outcome}`);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('NEXT_REDIRECT')) throw error;
    redirect(`/checkout/${token}/sandbox?message=${encodeURIComponent('The sandbox simulator is unavailable.')}`);
  }
}
