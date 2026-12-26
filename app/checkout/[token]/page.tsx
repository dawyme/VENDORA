import Link from 'next/link';
import { notFound } from 'next/navigation';
import { supabase } from '@/lib/supabase/server';
import { formatMoney } from '@/lib/commerce/format';
import { resolvePaymentAdapter } from '@/lib/payments/registry';
import { getCatalogEntry } from '@/lib/payments/catalog';
import { startPaymentAction } from '@/app/checkout/actions';
import { applyCheckoutPromotionAction } from '@/app/dashboard/growth-actions';

export const dynamic = 'force-dynamic';

type Session = {
  store_name: string;
  store_slug: string;
  order_number: string;
  total_minor: number;
  currency: string;
  status: string;
  payment_status: string;
  provider_code: string | null;
  wallet_code: string | null;
  flow_type: string | null;
  connection_id: string | null;
  expires_at: string;
  is_expired: boolean;
  created_at: string;
  discount_minor?: number;
  subtotal_minor?: number;
  tax_minor?: number;
  shipping_minor?: number;
  promotion_code?: string | null;
  promotion_name?: string | null;
};

async function loadSession(token: string): Promise<Session | null> {
  const client = await supabase({ readOnly: true });
  const { data, error } = await client.rpc('get_checkout_session', { p_public_token: token });
  if (error || !data || typeof data !== 'object') return null;
  return data as Session;
}

export default async function CheckoutPaymentPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ message?: string; cancelled?: string; saved?: string }>;
}) {
  const [{ token }, query] = await Promise.all([params, searchParams]);
  if (!/^[0-9a-f]{64}$/.test(token)) notFound();
  const session = await loadSession(token);
  if (!session) notFound();

  const provider = session.provider_code ? await resolvePaymentAdapter({
    code: session.provider_code,
    connectionId: session.connection_id,
  }) : null;
  const catalogEntry = session.provider_code ? getCatalogEntry(session.provider_code) : null;
  const expired = session.is_expired;
  const paid = session.payment_status === 'paid' || session.status === 'paid';
  const providerReady = Boolean(provider?.isConfigured());
  const providerLabel = provider?.label ?? catalogEntry?.name ?? session.provider_code ?? 'Not configured';

  return (
    <main className="checkout-standalone">
      <span className="shop-kicker">SECURE PAYMENT · {session.store_name.toUpperCase()}</span>
      <h1>Order {session.order_number}</h1>
      <p className="checkout-lede">
        {formatMoney(session.total_minor, session.currency)} · {session.currency} · payment status <strong>{session.payment_status}</strong>
      </p>

      {query.message && <div className="status-toast" role="status"><span>!</span>{query.message}</div>}
      {query.cancelled && <div className="status-toast" role="status"><span>!</span>Payment was cancelled. No charge was made and no order was marked paid.</div>}
      {query.saved && <div className="status-toast success-toast" role="status"><span>✓</span>{query.saved}</div>}

      {!paid && !expired && <section className="checkout-panel checkout-promotion-panel"><h2>Have a promotion code?</h2><p>Apply a code before starting payment. The order total is recalculated securely; an existing payment attempt cannot be discounted.</p><form action={applyCheckoutPromotionAction} className="phase4-inline-form"><input type="hidden" name="checkout_token" value={token} /><label>Promotion code<input name="promotion_code" maxLength={40} autoComplete="off" placeholder="WEEKEND10" /></label><button className="button-secondary" type="submit">Apply promotion</button></form></section>}
      <section className="checkout-panel">
        <h2>Payment session</h2>
        <dl className="checkout-kv">
          <div><dt>Store</dt><dd>{session.store_name}</dd></div>
          {typeof session.subtotal_minor === 'number' && <div><dt>Subtotal</dt><dd>{formatMoney(session.subtotal_minor, session.currency)}</dd></div>}
          {typeof session.shipping_minor === 'number' && <div><dt>Shipping</dt><dd>{formatMoney(session.shipping_minor, session.currency)}</dd></div>}
          {typeof session.tax_minor === 'number' && <div><dt>Tax</dt><dd>{formatMoney(session.tax_minor, session.currency)}</dd></div>}
          {typeof session.discount_minor === 'number' && session.discount_minor > 0 && <div><dt>Discount {session.promotion_code ? `· ${session.promotion_code}` : ''}</dt><dd>−{formatMoney(session.discount_minor, session.currency)}</dd></div>}
          <div><dt>Total</dt><dd><strong>{formatMoney(session.total_minor, session.currency)}</strong></dd></div>
          <div><dt>Provider</dt><dd>{providerLabel}</dd></div>
          <div><dt>Session status</dt><dd>{session.status}</dd></div>
          <div><dt>Expires</dt><dd>{new Date(session.expires_at).toLocaleString()}</dd></div>
        </dl>

        {paid ? (
          <div className="checkout-success">
            <strong>Payment verified.</strong>
            <p>A signed provider webhook confirmed this payment. You can close this page or review the status below.</p>
            <Link className="button-primary" href={`/checkout/${token}/return`}>View confirmation ↗</Link>
          </div>
        ) : expired ? (
          <p className="checkout-warning">This checkout session has expired. Return to the store to start a new one.</p>
        ) : !providerReady ? (
          <p className="checkout-warning">
            This payment provider is not configured on the deployment. No charge can be started and this order remains unpaid.
            {provider?.configurationReason() ? ` ${provider.configurationReason()}` : ''}
          </p>
        ) : (
          <form action={startPaymentAction} className="checkout-pay-form">
            <input type="hidden" name="checkout_token" value={token} />
            <input type="hidden" name="provider_code" value={session.provider_code ?? ''} />
            <p>You will be redirected to the provider&apos;s secure page. Returning from that redirect never marks an order paid by itself.</p>
            <button className="button-primary" type="submit">Continue to {providerLabel} ↗</button>
          </form>
        )}

        {provider?.code === 'sandbox' && !paid && (
          <p className="checkout-simulation-note">
            Sandbox simulator enabled: this environment uses signed simulated provider events. It is not a live payment and cannot be enabled in production.
          </p>
        )}
      </section>

      <p className="checkout-honesty">
        Only a verified payment-provider webhook can change this order to paid. Browser redirects, query parameters and client-side requests are never trusted.
      </p>
      <Link className="checkout-back" href={`/s/${session.store_slug}`}>← Back to {session.store_name}</Link>
    </main>
  );
}
