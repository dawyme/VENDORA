import Link from 'next/link';
import { notFound } from 'next/navigation';
import { supabase } from '@/lib/supabase/server';
import { formatMoney } from '@/lib/commerce/format';
import { paymentServiceClient } from '@/lib/payments/server-client';
import { resolvePaymentAdapter } from '@/lib/payments/registry';
import { sha256Hex } from '@/lib/payments/signature.mjs';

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
  searchParams: Promise<{ provider?: string; simulated?: string; token?: string }>;
}) {
  const [{ token }, query] = await Promise.all([params, searchParams]);
  if (!/^[0-9a-f]{64}$/.test(token)) notFound();
  const client = await supabase({ readOnly: true });
  const { data, error } = await client.rpc('get_checkout_session', { p_public_token: token });
  if (error || !data || typeof data !== 'object') notFound();
  let session = data as Session;
  let captureNote: string | null = null;
  // PayPal only moves an approved order to captured when the merchant's server captures it. Capturing is
  // idempotent and writes no payment state: the order is still marked paid only by the verified webhook.
  if ((query.provider === 'paypal' || session.provider_code === 'paypal') && query.token && session.payment_status !== 'paid') {
    try {
      const service = paymentServiceClient();
      const { data: context } = await service.rpc('get_provider_capture_context', { p_public_token_hash: sha256Hex(token) });
      const capture = context as { provider_code: string; provider_session_id: string; connection_id: string | null; organization_id: string; mode: 'test' | 'live' | null } | null;
      if (!capture) captureNote = 'No pending PayPal payment was found for this checkout, so no capture was attempted.';
      else if (capture.provider_session_id !== query.token) captureNote = 'The PayPal order in the return link does not match this checkout, so no capture was attempted.';
      else if (!capture.connection_id) captureNote = 'This payment has no merchant PayPal connection, so no capture was attempted.';
      else {
        const adapter = await resolvePaymentAdapter({ code: capture.provider_code, connectionId: capture.connection_id, organizationId: capture.organization_id, mode: capture.mode ?? undefined });
        if (!adapter?.captureApprovedOrder) captureNote = 'This provider connection could not be loaded for capture.';
        else {
          const result = await adapter.captureApprovedOrder(capture.provider_session_id);
          captureNote = result.captured ? 'PayPal capture requested; waiting for the verified webhook.' : 'PayPal reports this order was already captured; waiting for the verified webhook.';
        }
        const refreshed = await client.rpc('get_checkout_session', { p_public_token: token });
        if (!refreshed.error && refreshed.data && typeof refreshed.data === 'object') session = refreshed.data as Session;
      }
    } catch (error) {
      // Capture is best-effort here; the status below stays pending until PayPal confirms by webhook.
      const known = ['PayPal is not configured.', 'PayPal OAuth token request failed.', 'PayPal could not capture the approved order.', 'Invalid PayPal order reference.'];
      captureNote = error instanceof Error && known.includes(error.message) ? error.message : 'PayPal capture could not be completed.';
    }
  } else if ((query.provider === 'paypal' || session.provider_code === 'paypal') && !query.token && session.payment_status !== 'paid') {
    captureNote = 'This page was opened without PayPal\'s order reference (for example via Refresh status), so no capture was attempted. Return from PayPal again to capture.';
  }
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
        {captureNote && <p><strong>Capture:</strong> {captureNote}</p>}
        <dl className="checkout-kv">
          <div><dt>Payment status</dt><dd>{session.payment_status}</dd></div>
          <div><dt>Checkout status</dt><dd>{session.status}</dd></div>
          <div><dt>Provider</dt><dd>{query.provider ?? session.provider_code ?? '—'}</dd></div>
        </dl>
        <Link className="button-primary" href={`/checkout/${token}/return${query.provider ? `?provider=${encodeURIComponent(query.provider)}${query.token ? `&token=${encodeURIComponent(query.token)}` : ''}` : ''}`}>Refresh status ↗</Link>
      </section>
      <Link className="checkout-back" href={`/s/${session.store_slug}`}>← Back to {session.store_name}</Link>
    </main>
  );
}
