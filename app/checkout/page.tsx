import Link from 'next/link';

export const dynamic = 'force-dynamic';

export default async function CheckoutIndexPage({ searchParams }: { searchParams: Promise<{ message?: string }> }) {
  const query = await searchParams;
  return (
    <main className="checkout-standalone">
      <span className="shop-kicker">VENDORA CHECKOUT</span>
      <h1>Checkout sessions are private.</h1>
      {query.message && <div className="status-toast" role="status"><span>!</span>{query.message}</div>}
      <p>Open a storefront, add an item to your bag and continue to checkout. Each session has its own unguessable link.</p>
      <Link className="button-primary" href="/">Return to VENDORA ↗</Link>
    </main>
  );
}
