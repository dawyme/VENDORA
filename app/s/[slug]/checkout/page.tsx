import type { Metadata } from 'next';
import type { CSSProperties } from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { supabase } from '@/lib/supabase/server';
import { configuredProviderCodes, providerStatuses } from '@/lib/payments/registry';
import {
  CheckoutForm,
  type CheckoutProduct,
  type CheckoutProvider,
  type CheckoutShippingMethod,
} from './CheckoutForm';

export const dynamic = 'force-dynamic';

type Options = {
  store: { name: string; slug: string; theme_key: string; primary_color: string; accent_color: string };
  catalog: CheckoutProduct[];
  shipping_methods: CheckoutShippingMethod[];
  providers: Array<{ code: 'stripe' | 'sandbox'; mode: string; display_name: string }>;
};

async function loadOptions(slug: string): Promise<Options | null> {
  const client = await supabase({ readOnly: true });
  const { data, error } = await client.rpc('get_published_checkout_options', { p_store_slug: slug });
  if (error || !data || typeof data !== 'object') return null;
  return data as Options;
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const options = await loadOptions(slug);
  return {
    title: options ? `Checkout · ${options.store.name}` : 'Checkout unavailable · VENDORA',
    robots: { index: false, follow: false },
  };
}

export default async function StoreCheckoutPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ message?: string }>;
}) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const options = await loadOptions(slug);
  if (!options) notFound();

  const statusByCode = new Map(providerStatuses().map((status) => [status.code, status]));
  const enabledByCode = new Map(options.providers.map((provider) => [provider.code, provider]));
  const providers: CheckoutProvider[] = configuredProviderCodes()
    .filter((code) => enabledByCode.has(code))
    .map((code) => {
      const status = statusByCode.get(code)!;
      const configured = enabledByCode.get(code)!;
      return { code, label: configured.display_name || status.label, mode: configured.mode, simulation: status.simulation };
    });

  const style = {
    '--store-primary': options.store.primary_color,
    '--store-accent': options.store.accent_color,
  } as CSSProperties;

  return (
    <div className={`storefront checkout-page theme-${options.store.theme_key}`} style={style}>
      <header className="shop-header">
        <Link className="shop-brand" href={`/s/${slug}`} aria-label={options.store.name}>
          <span className="shop-brand-icon">{options.store.name.slice(0, 1).toUpperCase()}</span>
          <strong>{options.store.name}</strong>
        </Link>
        <nav aria-label="Store navigation"><Link href={`/s/${slug}`}>← Continue shopping</Link></nav>
      </header>
      <main className="checkout-main">
        <div className="checkout-heading">
          <span className="shop-kicker">SECURE CHECKOUT</span>
          <h1>Almost there.</h1>
          <p>Review your items, tell us where to ship them, and continue to a verified payment provider.</p>
        </div>
        {query.message && <div className="status-toast" role="status"><span>!</span>{query.message}</div>}
        <CheckoutForm
          storeSlug={slug}
          storeName={options.store.name}
          catalog={options.catalog ?? []}
          shippingMethods={options.shipping_methods ?? []}
          providers={providers}
        />
      </main>
      <footer className="shop-footer">
        <span>An independent storefront, powered by Vendora.</span>
        <span>© {new Date().getFullYear()} {options.store.name}</span>
      </footer>
    </div>
  );
}
