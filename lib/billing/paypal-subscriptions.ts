import 'server-only';
import { decimalToMinor } from '@/lib/payments/money.mjs';

const PAYPAL_SANDBOX = 'https://api-m.sandbox.paypal.com';

type Credentials = { clientId: string; clientSecret: string; webhookId: string };
function credentials(): Credentials {
  if (process.env.VERCEL_ENV === 'production' || process.env.NODE_ENV === 'production' && !process.env.VERCEL_ENV) {
    throw new Error('Subscription sandbox checkout is disabled in Production.');
  }
  const { PAYPAL_SUBSCRIPTION_CLIENT_ID: clientId, PAYPAL_SUBSCRIPTION_CLIENT_SECRET: clientSecret, PAYPAL_SUBSCRIPTION_WEBHOOK_ID: webhookId } = process.env;
  if (!clientId || !clientSecret || !webhookId) throw new Error('PayPal subscription sandbox credentials are not configured.');
  return { clientId, clientSecret, webhookId };
}

async function accessToken(config: Credentials): Promise<string> {
  const response = await fetch(`${PAYPAL_SANDBOX}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`, 'utf8').toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('PayPal sandbox authentication failed.');
  const result = await response.json() as { access_token?: string };
  if (!result.access_token) throw new Error('PayPal sandbox returned no access token.');
  return result.access_token;
}

function safeReturnOrigin(): string {
  const raw = process.env.NEXT_PUBLIC_SITE_URL ?? '';
  let origin: URL;
  try { origin = new URL(raw); } catch { throw new Error('A canonical site URL is required for billing return links.'); }
  if (!['https:', 'http:'].includes(origin.protocol) || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new Error('The configured site URL is invalid.');
  }
  if (origin.protocol === 'http:' && process.env.NODE_ENV === 'production') throw new Error('Production billing links require HTTPS.');
  return origin.origin;
}

export async function createPayPalSubscription(input: {
  intentId: string;
  providerPlanId: string;
  amountMinor: number;
  currency: string;
  period: 'month' | 'year';
}): Promise<{ subscriptionId: string; approvalUrl: string }> {
  const config = credentials();
  if (!/^[0-9a-f-]{36}$/i.test(input.intentId) || !input.providerPlanId || input.providerPlanId.length > 255) throw new Error('Invalid billing checkout reference.');
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0 || input.currency !== 'USD') throw new Error('Invalid subscription catalog price.');
  const token = await accessToken(config);
  const planResponse = await fetch(`${PAYPAL_SANDBOX}/v1/billing/plans/${encodeURIComponent(input.providerPlanId)}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, cache: 'no-store',
  });
  if (!planResponse.ok) throw new Error('The configured PayPal sandbox plan could not be verified.');
  const providerPlan = await planResponse.json() as {
    id?: string; status?: string; billing_cycles?: Array<{ frequency?: { interval_unit?: string; interval_count?: number }; tenure_type?: string; pricing_scheme?: { fixed_price?: { value?: string; currency_code?: string } } }>;
  };
  const expectedInterval = input.period === 'year' ? 'YEAR' : 'MONTH';
  const regular = providerPlan.billing_cycles?.find((cycle) => cycle.tenure_type === 'REGULAR');
  const actualMinor = decimalToMinor(regular?.pricing_scheme?.fixed_price?.value, regular?.pricing_scheme?.fixed_price?.currency_code ?? '');
  if (providerPlan.id !== input.providerPlanId || providerPlan.status !== 'ACTIVE' || regular?.frequency?.interval_unit !== expectedInterval
    || regular.frequency.interval_count !== 1 || actualMinor !== input.amountMinor
    || regular.pricing_scheme?.fixed_price?.currency_code !== input.currency) {
    throw new Error('The PayPal plan price or recurrence does not match the VENDORA catalog.');
  }
  const origin = safeReturnOrigin();
  const response = await fetch(`${PAYPAL_SANDBOX}/v1/billing/subscriptions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json',
      'PayPal-Request-Id': input.intentId,
    },
    body: JSON.stringify({
      plan_id: input.providerPlanId,
      custom_id: input.intentId,
      application_context: {
        brand_name: 'VENDORA', user_action: 'SUBSCRIBE_NOW', shipping_preference: 'NO_SHIPPING',
        return_url: `${origin}/dashboard/plan?billing=return`,
        cancel_url: `${origin}/dashboard/plan?billing=cancel`,
      },
    }),
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('PayPal could not create the sandbox subscription.');
  const created = await response.json() as { id?: string; links?: Array<{ rel?: string; href?: string }> };
  const approval = created.links?.find((link) => link.rel === 'approve' || link.rel === 'payer-action');
  if (!created.id || !approval?.href) throw new Error('PayPal returned an incomplete subscription approval link.');
  let approvalUrl: URL;
  try { approvalUrl = new URL(approval.href); } catch { throw new Error('PayPal returned an invalid approval link.'); }
  if (approvalUrl.protocol !== 'https:' || !['paypal.com', 'www.paypal.com', 'sandbox.paypal.com', 'www.sandbox.paypal.com'].includes(approvalUrl.hostname)) {
    throw new Error('PayPal returned an unexpected approval host.');
  }
  return { subscriptionId: created.id, approvalUrl: approvalUrl.href };
}

export async function verifyPayPalSubscriptionWebhook(rawBody: string, headers: Headers): Promise<Record<string, unknown> | null> {
  const config = credentials();
  if (rawBody.length > 1_000_000) return null;
  let event: Record<string, unknown>;
  try { event = JSON.parse(rawBody) as Record<string, unknown>; } catch { return null; }
  if (typeof event.id !== 'string' || typeof event.event_type !== 'string') return null;
  const certUrl = headers.get('paypal-cert-url') ?? '';
  try {
    const cert = new URL(certUrl);
    if (cert.protocol !== 'https:' || !(cert.hostname === 'paypal.com' || cert.hostname.endsWith('.paypal.com'))) return null;
  } catch { return null; }
  const transmissionTime = headers.get('paypal-transmission-time') ?? '';
  if (!transmissionTime || Number.isNaN(Date.parse(transmissionTime))) return null;
  const token = await accessToken(config);
  const verify = await fetch(`${PAYPAL_SANDBOX}/v1/notifications/verify-webhook-signature`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      auth_algo: headers.get('paypal-auth-algo') ?? '', cert_url: certUrl,
      transmission_id: headers.get('paypal-transmission-id') ?? '',
      transmission_sig: headers.get('paypal-transmission-sig') ?? '',
      transmission_time: transmissionTime, webhook_id: config.webhookId, webhook_event: event,
    }), cache: 'no-store',
  });
  if (!verify.ok) return null;
  const result = await verify.json() as { verification_status?: string };
  return result.verification_status === 'SUCCESS' ? event : null;
}

export async function revisePayPalSubscription(input: {
  externalSubscriptionId: string;
  providerPlanId: string;
  idempotencyKey: string;
  amountMinor: number;
  period: 'month' | 'year';
}): Promise<{ approvalUrl: string }> {
  const config = credentials();
  if (!/^[A-Z0-9-]{5,80}$/i.test(input.externalSubscriptionId) || !/^[A-Z0-9-]{1,255}$/i.test(input.providerPlanId)
    || !/^[0-9a-f-]{36}$/i.test(input.idempotencyKey) || !Number.isSafeInteger(input.amountMinor) || input.amountMinor<=0) throw new Error('Invalid PayPal plan-change reference.');
  const token = await accessToken(config);
  const planResponse = await fetch(`${PAYPAL_SANDBOX}/v1/billing/plans/${encodeURIComponent(input.providerPlanId)}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, cache: 'no-store',
  });
  if (!planResponse.ok) throw new Error('The configured PayPal plan could not be verified.');
  const providerPlan = await planResponse.json() as {
    id?: string; status?: string; billing_cycles?: Array<{ frequency?: { interval_unit?: string; interval_count?: number }; tenure_type?: string; pricing_scheme?: { fixed_price?: { value?: string; currency_code?: string } } }>;
  };
  const expectedInterval = input.period === 'year' ? 'YEAR' : 'MONTH';
  const regular = providerPlan.billing_cycles?.find((cycle) => cycle.tenure_type === 'REGULAR');
  if (providerPlan.id !== input.providerPlanId || providerPlan.status !== 'ACTIVE' || regular?.frequency?.interval_unit !== expectedInterval
    || regular.frequency.interval_count !== 1 || decimalToMinor(regular.pricing_scheme?.fixed_price?.value, regular.pricing_scheme?.fixed_price?.currency_code ?? '') !== input.amountMinor
    || regular.pricing_scheme?.fixed_price?.currency_code !== 'USD') throw new Error('The PayPal plan price or recurrence does not match the VENDORA catalog.');
  const response = await fetch(`${PAYPAL_SANDBOX}/v1/billing/subscriptions/${encodeURIComponent(input.externalSubscriptionId)}/revise`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json', 'PayPal-Request-Id': input.idempotencyKey },
    body: JSON.stringify({ plan_id: input.providerPlanId }), cache: 'no-store',
  });
  if (!response.ok) throw new Error('PayPal could not revise the sandbox subscription.');
  const result = await response.json() as { links?: Array<{ rel?: string; href?: string }> };
  const link = result.links?.find((item) => item.rel === 'approve' || item.rel === 'payer-action');
  if (!link?.href) throw new Error('PayPal returned no subscriber approval link.');
  let approval: URL;
  try { approval = new URL(link.href); } catch { throw new Error('PayPal returned an invalid plan-change approval link.'); }
  if (approval.protocol !== 'https:' || !['paypal.com', 'www.paypal.com', 'sandbox.paypal.com', 'www.sandbox.paypal.com'].includes(approval.hostname)) {
    throw new Error('PayPal returned an unexpected plan-change approval host.');
  }
  return { approvalUrl: approval.href };
}

export async function paypalSubscriptionAction(externalId: string, action: 'suspend' | 'activate'): Promise<void> {
  const config = credentials();
  if (!/^[A-Z0-9-]{5,80}$/i.test(externalId)) throw new Error('Invalid PayPal subscription reference.');
  const token = await accessToken(config);
  const body = action === 'suspend' ? { reason: 'Merchant requested cancellation at the end of the paid period.' } : {};
  const response = await fetch(`${PAYPAL_SANDBOX}/v1/billing/subscriptions/${encodeURIComponent(externalId)}/${action}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), cache: 'no-store',
  });
  if (!response.ok && response.status !== 204) throw new Error(`PayPal could not ${action} this subscription.`);
}
