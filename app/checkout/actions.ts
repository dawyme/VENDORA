'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { supabase } from '@/lib/supabase/server';
import { isPaymentProviderCode, resolvePaymentAdapter } from '@/lib/payments/registry';
import { getCatalogEntry, isProviderCheckoutEligible } from '@/lib/payments/catalog';
import { isSandboxEnabled } from '@/lib/payments/config';
import { paymentServiceClient } from '@/lib/payments/server-client';
import { buildSandboxPaymentEvent } from '@/lib/payments/providers/sandbox';
import { processIncomingWebhook } from '@/lib/payments/webhook';
import { sha256Hex } from '@/lib/payments/signature.mjs';
import { validateCheckoutInput } from '@/lib/payments/validation';
import type { PaymentProviderAdapter } from '@/lib/payments/types';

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
    buyerPhone: field(form, 'buyer_phone'),
    orderNotes: String(form.get('order_notes') ?? ''),
    shippingMethodCode: field(form, 'shipping_method_code'),
    providerCode: field(form, 'provider_code'),
    walletCode: field(form, 'wallet_code'),
    flowType: field(form, 'flow_type'),
    customerCountry: field(form, 'customer_country'),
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

  if (!isPaymentProviderCode(parsed.data.providerCode)) {
    redirect(`${returnPath}?message=${encodeURIComponent('Select a payment method.')}`);
  }
  const catalogEntry = getCatalogEntry(parsed.data.providerCode);
  if (!catalogEntry || !isProviderCheckoutEligible(catalogEntry)) {
    redirect(`${returnPath}?message=${encodeURIComponent('This payment method is not available for live checkout yet.')}`);
  }

  const client = await supabase();
  const { data, error } = await client.rpc('create_checkout_session_with_business', {
    p_store_slug: parsed.data.storeSlug,
    p_items: parsed.data.items,
    p_buyer_email: parsed.data.buyerEmail,
    p_buyer_name: parsed.data.buyerName,
    p_shipping_address: parsed.data.shippingAddress,
    p_shipping_method_code: parsed.data.shippingMethodCode,
    p_provider_code: parsed.data.providerCode,
    p_idempotency_key: parsed.data.idempotencyKey,
    p_wallet_code: parsed.data.walletCode,
    p_flow_type: parsed.data.flowType,
    p_customer_country: parsed.data.customerCountry,
    p_promotion_code: field(form, 'promotion_code').toUpperCase(),
    p_buyer_phone: parsed.data.buyerPhone,
    p_order_notes: parsed.data.orderNotes,
  });

  if (error || !data || typeof data !== 'object' || typeof (data as { checkout_token?: unknown }).checkout_token !== 'string') {
    const message = safeCheckoutError(error?.message);
    redirect(`${returnPath}?message=${encodeURIComponent(message)}`);
  }
  const token = (data as { checkout_token: string }).checkout_token;
  // Checkout-start analytics is recorded by the checkout-session insert trigger.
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
    'Guest checkout is disabled for this store',
    'Sign in with the email address used for this order',
    'A phone number is required for this store',
    'Enter a valid phone number',
    'Order notes are disabled for this store',
    'Order notes must be 1000 characters or fewer',
    'The selected shipping method is not available for this delivery address',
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
    connection_id: string | null;
    wallet_code: string | null;
    flow_type: string | null;
    customer_country: string | null;
  };
  let adapter: PaymentProviderAdapter | null = null;
  try {
    adapter = await resolvePaymentAdapter({
      code: providerCode,
      connectionId: session.connection_id,
      mode: session.mode,
    });
  } catch {
    adapter = null;
  }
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
      walletCode: session.wallet_code,
      flowType: session.flow_type,
      customerCountry: session.customer_country,
      connectionId: session.connection_id,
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
    const { data: context, error: contextError } = await service.rpc('get_sandbox_payment_context', {
      p_public_token_hash: sha256Hex(token),
    });
    if (contextError || !context || typeof context !== 'object') {
      redirect(`/checkout/${token}/sandbox?message=${encodeURIComponent('Start the sandbox payment first.')}`);
    }
    const paymentSession = context as {
      payment_session_id: string;
      provider_session_id: string;
      amount_minor: number;
      currency: string;
      status: string;
      connection_id: string | null;
      wallet_code: string | null;
      flow_type: string | null;
      customer_country: string | null;
    };

    const signed = buildSandboxPaymentEvent({
      paymentSessionId: paymentSession.payment_session_id,
      providerSessionId: paymentSession.provider_session_id,
      amountMinor: paymentSession.amount_minor,
      currency: paymentSession.currency,
      eventType: outcome === 'failed' ? 'sandbox.payment.failed' : 'sandbox.payment.succeeded',
      connectionId: paymentSession.connection_id,
      walletCode: paymentSession.wallet_code,
      flowType: paymentSession.flow_type,
    });
    const result = await processIncomingWebhook('sandbox', signed.rawBody, new Headers({
      'content-type': 'application/json',
      'x-vendora-signature': signed.header,
    }), {
      connectionId: paymentSession.connection_id,
      walletCode: paymentSession.wallet_code,
      flowType: paymentSession.flow_type,
      providerMode: 'test',
    });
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
