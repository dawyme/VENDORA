import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { supabase } from '@/lib/supabase/server';
import { formatMoney } from '@/lib/commerce/format';
import { isSandboxEnabled } from '@/lib/payments/config';
import { simulateSandboxPaymentAction } from '@/app/checkout/actions';

export const dynamic = 'force-dynamic';

export default async function SandboxPaymentPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ message?: string }>;
}) {
  const [{ token }, query] = await Promise.all([params, searchParams]);
  if (!/^[0-9a-f]{64}$/.test(token)) notFound();
  if (!isSandboxEnabled()) redirect(`/checkout/${token}?message=${encodeURIComponent('The sandbox simulator is disabled.')}`);

  const client = await supabase({ readOnly: true });
  const { data } = await client.rpc('get_checkout_session', { p_public_token: token });
  const session = data as { store_name?: string; order_number?: string; total_minor?: number; currency?: string; provider_code?: string; status?: string } | null;
  if (!session || session.provider_code !== 'sandbox') notFound();

  return (
    <main className="checkout-standalone">
      <span className="shop-kicker">SANDBOX PAYMENT SIMULATOR · NO REAL CHARGE</span>
      <h1>Simulated provider page</h1>
      <p className="checkout-lede">
        {session.store_name} · {session.order_number} · {formatMoney(session.total_minor ?? 0, session.currency ?? 'USD')}
      </p>
      {query.message && <div className="status-toast" role="status"><span>!</span>{query.message}</div>}
      <section className="checkout-panel sandbox-panel">
        <h2>This is not a live payment</h2>
        <p>
          No money moves and no card is involved. Confirming below makes the server create a cryptographically signed sandbox
          webhook and send it through the same verification and ledger path used by a real provider. The browser cannot mark the order paid directly.
        </p>
        <div className="sandbox-actions">
          <form action={simulateSandboxPaymentAction}>
            <input type="hidden" name="checkout_token" value={token} />
            <input type="hidden" name="outcome" value="succeeded" />
            <button className="button-primary" type="submit">Simulate verified payment ↗</button>
          </form>
          <form action={simulateSandboxPaymentAction}>
            <input type="hidden" name="checkout_token" value={token} />
            <input type="hidden" name="outcome" value="failed" />
            <button className="button-outline-danger" type="submit">Simulate failed payment</button>
          </form>
        </div>
      </section>
      <Link className="checkout-back" href={`/checkout/${token}`}>← Back to checkout session</Link>
    </main>
  );
}
