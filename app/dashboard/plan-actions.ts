'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { randomUUID } from 'node:crypto';
import { supabase } from '@/lib/supabase/server';
import { paymentServiceClient } from '@/lib/payments/server-client';
import { createPayPalSubscription, paypalSubscriptionAction, revisePayPalSubscription } from '@/lib/billing/paypal-subscriptions';

const value = (form: FormData, key: string) => String(form.get(key) ?? '').trim();
function messagePath(message: string): never { redirect(`/dashboard/plan?billing=${encodeURIComponent(message)}`); }

export async function beginSubscriptionCheckout(form: FormData) {
  const client = await supabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user?.email_confirmed_at) redirect('/login');
  const planCode = value(form, 'plan_code');
  const period = value(form, 'billing_period');
  if (!['business', 'professional'].includes(planCode) || !['month', 'year'].includes(period)) messagePath('invalid-selection');
  const idempotencyKey = randomUUID();
  const { data, error } = await client.rpc('merchant_begin_subscription_checkout', {
    p_plan_code: planCode, p_billing_period: period, p_idempotency_key: idempotencyKey,
  });
  if (error || !data || typeof data !== 'object') messagePath('checkout-unavailable');
  const intent = data as { intent_id?: string; amount_minor?: number; currency?: string; provider_plan_id?: string; approval_url?: string; provider_subscription_id?: string; status?: string };
  if (!intent.intent_id || !Number.isSafeInteger(Number(intent.amount_minor)) || !intent.provider_plan_id) messagePath('checkout-incomplete');
  if (intent.approval_url && /^https:\/\/(www\.)?paypal\.com\//.test(intent.approval_url)) redirect(intent.approval_url);
  let approvalUrl: string;
  try {
    const created = await createPayPalSubscription({
      intentId: intent.intent_id,
      providerPlanId: intent.provider_plan_id,
      amountMinor: Number(intent.amount_minor),
      currency: String(intent.currency ?? ''),
      period: period as 'month' | 'year',
    });
    const service = paymentServiceClient();
    const attached = await service.rpc('billing_attach_paypal_checkout', {
      p_intent_id: intent.intent_id,
      p_provider_subscription_id: created.subscriptionId,
      p_approval_url: created.approvalUrl,
    });
    if (attached.error) throw new Error('Checkout link could not be securely attached.');
    approvalUrl = created.approvalUrl;
  } catch {
    messagePath('sandbox-provider-unavailable');
  }
  redirect(approvalUrl);
}

async function changeCancellation(form: FormData, cancel: boolean) {
  const client = await supabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user?.email_confirmed_at) redirect('/login');
  const { data, error } = await client.rpc('merchant_subscription_control_context');
  if (error || !data || typeof data !== 'object') messagePath('subscription-unavailable');
  const context = data as { external_subscription_id?: string; can_cancel?: boolean; can_reactivate?: boolean };
  if (cancel ? context.can_cancel !== true : context.can_reactivate !== true) messagePath('subscription-state-changed');
  const { error: stateError } = await client.rpc('merchant_set_subscription_cancel_at_period_end', { p_cancel: cancel });
  if (stateError) messagePath('subscription-state-changed');
  try {
    await paypalSubscriptionAction(String(context.external_subscription_id ?? ''), cancel ? 'suspend' : 'activate');
  } catch {
    await client.rpc('merchant_set_subscription_cancel_at_period_end', { p_cancel: !cancel });
    messagePath(cancel ? 'cancel-not-confirmed' : 'reactivate-not-confirmed');
  }
  revalidatePath('/dashboard/plan');
  revalidatePath('/dashboard');
  messagePath(cancel ? 'cancellation-scheduled' : 'subscription-reactivated');
}

export async function requestSubscriptionPlanChange(form: FormData) {
  const client = await supabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user?.email_confirmed_at) redirect('/login');
  const planCode = value(form, 'plan_code');
  const period = value(form, 'billing_period');
  const idempotencyKey = value(form, 'idempotency_key');
  if (!['business', 'professional'].includes(planCode) || !['month', 'year'].includes(period)
    || !/^[0-9a-f-]{36}$/i.test(idempotencyKey)) messagePath('invalid-selection');
  const { data, error } = await client.rpc('merchant_begin_subscription_change', {
    p_plan_code: planCode, p_billing_period: period, p_idempotency_key: idempotencyKey,
  });
  if (error || !data || typeof data !== 'object') messagePath('plan-change-unavailable');
  const change = data as { request_id?: string; external_subscription_id?: string; external_plan_id?: string; amount_minor?: number; currency?: string; billing_period?: string; idempotency_key?: string; approval_url?: string; status?: string };
  if (change.approval_url && /^https:\/\/(www\.)?paypal\.com\//.test(change.approval_url)) redirect(change.approval_url);
  if (!change.request_id || !change.external_subscription_id || !change.external_plan_id || !change.idempotency_key) messagePath('plan-change-incomplete');
  let approvalUrl: string;
  try {
    const revised = await revisePayPalSubscription({
      externalSubscriptionId: change.external_subscription_id,
      providerPlanId: change.external_plan_id,
      idempotencyKey: change.idempotency_key,
      amountMinor: Number(change.amount_minor),
      period: period as 'month' | 'year',
    });
    const service = paymentServiceClient();
    const attached = await service.rpc('billing_attach_paypal_plan_change', {
      p_request_id: change.request_id, p_approval_url: revised.approvalUrl,
    });
    if (attached.error) throw new Error('PayPal approval could not be recorded.');
    approvalUrl = revised.approvalUrl;
  } catch {
    messagePath('plan-change-provider-unavailable');
  }
  redirect(approvalUrl);
}

export async function cancelSubscriptionAtPeriodEnd(form: FormData) { return changeCancellation(form, true); }
export async function reactivateSubscription(form: FormData) { return changeCancellation(form, false); }

export async function requestEnterpriseQuote(form: FormData) {
  const client = await supabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user?.email_confirmed_at) redirect('/login');
  const orders = Number(value(form, 'expected_monthly_orders'));
  const name = value(form, 'contact_name');
  const email = value(form, 'contact_email');
  const requirements = value(form, 'requirements');
  if (name.length < 2 || name.length > 120 || !/^[^@\s]+@[^@\s]+$/.test(email) || email.length > 254
    || !Number.isInteger(orders) || orders < 1 || orders > 100000000 || requirements.length < 10 || requirements.length > 2000) messagePath('quote-invalid');
  const { error } = await client.rpc('merchant_request_enterprise_quote', {
    p_contact_name: name, p_contact_email: email, p_expected_monthly_orders: orders, p_requirements: requirements,
  });
  if (error) messagePath('quote-unavailable');
  revalidatePath('/dashboard/plan');
  messagePath('quote-requested');
}

export async function respondEnterpriseQuote(form: FormData) {
  const client = await supabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user?.email_confirmed_at) redirect('/login');
  const requestId = value(form, 'request_id');
  const decision = value(form, 'decision');
  if (!/^[0-9a-f-]{36}$/i.test(requestId) || !['accept', 'decline'].includes(decision)) messagePath('quote-invalid');
  const { error } = await client.rpc('merchant_respond_enterprise_quote', { p_request_id: requestId, p_accept: decision === 'accept' });
  if (error) messagePath('quote-unavailable');
  revalidatePath('/dashboard/plan');
  messagePath(decision === 'accept' ? 'quote-accepted' : 'quote-declined');
}
