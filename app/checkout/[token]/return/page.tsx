import Link from 'next/link';
import { notFound } from 'next/navigation';
import { supabase } from '@/lib/supabase/server';
import { formatMoney } from '@/lib/commerce/format';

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
};

export default async function CheckoutReturnPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ provider?: string; simulated?: string }>;
}) {
  const [{ token }, query] = await Promise.all([params, searchParams]);
  if (!/^[0-9a-f]{64}$/.test(token)) notFound();
  const client = await supabase({ readOnly: true });
  const { data, error } = await client.rpc('get_checkout_session', { p_public_token: token });
  if (error || !data || typeof data !== 'object') notFound();
  const session = data as Session;
  const paid = session.payment_status === 'paid' || session.payment_status === 'partially_refunded' || session.payment_status === 'refunded';

  return (
    <main className="checkout-standalone">
      <span className="shop-kicker">PAYMENT RETURN · {session.store_name.toUpperCase()}</span>
      <h1>{paid ? 'Payment verified.' : 'Waiting for verification.'}</h1>
      <p className="checkout-lede">
        {session.order_number} · {formatMoney(session.total_minor, session.currency)} · status <strong>{session.payment_status}</strong>
      </p>

      {query.simulated && (
        <div className="checkout-simulation-note">
          Sandbox simulation ({query.simulated}) — no real payment was made. A signed simulated webhook was processed by the server.
        </div>
      )}

      <section className="checkout-panel">
        <h2>Why this page is honest</h2>
        <p>
          A provider redirect is only a return signal. This page does not write payment state. Only a signed webhook that
          passed HMAC verification and was processed by the privileged database function can mark an order paid.
        </p>
        <p>
          If your payment completed but the status below still shows pending, the webhook may still be in transit. Refresh
          this page in a moment; duplicate deliveries are safely ignored.
        </p>
        <dl className="checkout-kv">
          <div><dt>Payment status</dt><dd>{session.payment_status}</dd></div>
          <div><dt>Checkout status</dt><dd>{session.status}</dd></div>
          <div><dt>Provider</dt><dd>{query.provider ?? session.provider_code ?? '—'}</dd></div>
        </dl>
        <Link className="button-primary" href={`/checkout/${token}/return`}>Refresh status ↗</Link>
      </section>
      <Link className="checkout-back" href={`/s/${session.store_slug}`}>← Back to {session.store_name}</Link>
    </main>
  );
}
