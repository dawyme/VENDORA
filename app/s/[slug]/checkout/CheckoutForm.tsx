'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { formatMoney } from '@/lib/commerce/format';
import { createCheckoutSessionAction } from '@/app/checkout/actions';
import { checkoutTotals } from '@/lib/payments/checkout-totals';
import { ISO_COUNTRIES } from '@/lib/commerce/countries';

export const CART_STORAGE_KEY = 'vendora-cart';

export type CheckoutPreferences = {
  guest_checkout: boolean;
  require_phone: boolean;
  order_notes_enabled: boolean;
  default_tax_rate_bps: number;
  terms_url: string | null;
};

export type CartLine = { variant_id: string; quantity: number };
export type CheckoutVariant = {
  variant_id: string;
  title: string;
  price_minor: number | null;
  currency: string;
  availability: string;
};
export type CheckoutProduct = {
  product_slug: string;
  name: string;
  currency: string;
  variants: CheckoutVariant[];
};
export type CheckoutShippingMethod = {
  code: string;
  name: string;
  description: string;
  rate_minor: number;
  currency: string;
  estimated_days_min: number;
  estimated_days_max: number;
};
export type CheckoutProvider = { code: string; label: string; mode: string; simulation: boolean };
export type CheckoutWallet = {
  code: string;
  name: string;
  provider_code: string;
  kind: string;
  region: string;
  customer_countries: string[];
  merchant_countries: string[];
  currencies: string[];
  flows: string[];
  refund_support: string;
  status: string;
  docs_url: string;
};

function readCart(): CartLine[] {
  try {
    const raw = window.localStorage.getItem(CART_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry) => entry && typeof entry.variant_id === 'string' && Number.isInteger(entry.quantity) && entry.quantity > 0)
      .slice(0, 100)
      .map((entry) => ({ variant_id: String(entry.variant_id), quantity: Math.min(Number(entry.quantity), 10000) }));
  } catch {
    return [];
  }
}

export function CheckoutForm({
  storeSlug,
  storeName,
  catalog,
  shippingMethods,
  providers,
  walletMethods,
  preferences,
}: {
  storeSlug: string;
  storeName: string;
  catalog: CheckoutProduct[];
  shippingMethods: CheckoutShippingMethod[];
  providers: CheckoutProvider[];
  walletMethods: CheckoutWallet[];
  preferences: CheckoutPreferences;
}) {
  const [cart, setCart] = useState<CartLine[]>([]);
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [shippingCode, setShippingCode] = useState(shippingMethods[0]?.code ?? '');
  const [providerCode, setProviderCode] = useState(providers[0]?.code ?? '');
  const [walletCode, setWalletCode] = useState('');
  const [flowType, setFlowType] = useState('');
  const [customerCountry, setCustomerCountry] = useState('TT');

  useEffect(() => {
    // localStorage is browser-only; defer hydration-safe initialization so the
    // server and first client render agree.
    const timer = window.setTimeout(() => {
      setCart(readCart());
      setIdempotencyKey(`checkout-${crypto.randomUUID()}`);
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  const variantMap = useMemo(() => {
    const map = new Map<string, { product: CheckoutProduct; variant: CheckoutVariant }>();
    for (const product of catalog) {
      for (const variant of product.variants) map.set(variant.variant_id, { product, variant });
    }
    return map;
  }, [catalog]);

  const walletsForProvider = useMemo(() => walletMethods.filter((wallet) => wallet.provider_code === providerCode), [walletMethods, providerCode]);
  const selectedWallet = walletsForProvider.find((wallet) => wallet.code === walletCode) ?? null;
  const countryOptions = useMemo(() => {
    const set = new Set<string>(['TT', 'US', 'GB', 'CA', 'JM', 'BB', 'GY']);
    for (const wallet of walletMethods) for (const country of wallet.customer_countries ?? []) {
      if (/^[A-Z]{2}$/.test(country)) set.add(country);
    }
    return Array.from(set).sort();
  }, [walletMethods]);

  const visibleLines = cart.filter((line) => variantMap.has(line.variant_id));
  const { currency, subtotalMinor, shipping, taxMinor, totalMinor, currencyMismatch } = checkoutTotals({
    lines: visibleLines,
    variantMap,
    shippingCode,
    shippingMethods,
    taxRateBps: preferences.default_tax_rate_bps,
  });

  const updateQuantity = (variantId: string, delta: number) => {
    setCart((current) => current
      .map((line) => line.variant_id === variantId ? { ...line, quantity: Math.max(1, Math.min(10000, line.quantity + delta)) } : line));
  };
  const persist = (next: CartLine[]) => {
    setCart(next);
    try { window.localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
  };

  const ready = visibleLines.length > 0 && !currencyMismatch && shippingMethods.length > 0 && providers.length > 0 && idempotencyKey.length >= 8
    && (!walletCode || (flowType.length > 0 && Boolean(selectedWallet)));

  return (
    <div className="checkout-layout">
      <form action={createCheckoutSessionAction} className="checkout-form">
        <input type="hidden" name="store_slug" value={storeSlug} />
        <input type="hidden" name="items_json" value={JSON.stringify(visibleLines)} />
        <input type="hidden" name="idempotency_key" value={idempotencyKey} />
        <input type="hidden" name="wallet_code" value={walletCode} />
        <input type="hidden" name="flow_type" value={flowType} />
        <input type="hidden" name="customer_country" value={customerCountry} />

        <section className="checkout-section">
          <span className="checkout-kicker">01 / YOUR BAG</span>
          <h2>Items</h2>
          {!preferences.guest_checkout && <p className="checkout-warning">Guest checkout is disabled. <Link href={`/login?next=${encodeURIComponent(`/s/${storeSlug}/checkout`)}`}>Sign in</Link> with the email address used for this order before continuing.</p>}
          {currencyMismatch && <p className="checkout-warning" role="alert">This bag contains multiple currencies or a shipping rate in a different currency. Remove items or choose a matching shipping method before checkout.</p>}
          {visibleLines.length === 0 ? (
            <div className="checkout-empty">
              <strong>Your bag is empty.</strong>
              <p>Add a published item from the collection, then return here to check out.</p>
              <Link href={`/s/${storeSlug}`}>Browse the collection ↗</Link>
            </div>
          ) : (
            <ul className="checkout-lines">
              {visibleLines.map((line) => {
                const entry = variantMap.get(line.variant_id);
                if (!entry) return null;
                return (
                  <li key={line.variant_id}>
                    <div>
                      <strong>{entry.product.name}</strong>
                      <small>{entry.variant.title} · {formatMoney(entry.variant.price_minor, entry.variant.currency)}</small>
                    </div>
                    <div className="checkout-qty">
                      <button type="button" aria-label={`Decrease quantity of ${entry.product.name}`} onClick={() => updateQuantity(line.variant_id, -1)}>−</button>
                      <span>{line.quantity}</span>
                      <button type="button" aria-label={`Increase quantity of ${entry.product.name}`} onClick={() => updateQuantity(line.variant_id, 1)}>+</button>
                      <button type="button" className="checkout-remove" onClick={() => persist(cart.filter((item) => item.variant_id !== line.variant_id))}>Remove</button>
                    </div>
                    <strong>{formatMoney((entry.variant.price_minor ?? 0) * line.quantity, entry.variant.currency)}</strong>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="checkout-section">
          <span className="checkout-kicker">02 / CONTACT</span>
          <h2>Where should we send updates?</h2>
          <div className="checkout-fields">
            <label>Full name<input name="buyer_name" required maxLength={120} autoComplete="name" placeholder="Jordan Lee" /></label>
            <label>Email<input name="buyer_email" type="email" required maxLength={254} autoComplete="email" placeholder="you@example.com" /></label>
            <label className="checkout-wide">Phone {preferences.require_phone ? '(required)' : '(optional)'}<input name="buyer_phone" type="tel" required={preferences.require_phone} maxLength={32} autoComplete="tel" placeholder="+1 868 555 0100" /></label>
          </div>
        </section>

        <section className="checkout-section">
          <span className="checkout-kicker">03 / DELIVERY</span>
          <h2>Shipping address</h2>
          <div className="checkout-fields">
            <label className="checkout-wide">Street address<input name="line1" required maxLength={160} autoComplete="address-line1" placeholder="12 Garden Lane" /></label>
            <label className="checkout-wide">Apartment, suite (optional)<input name="line2" maxLength={160} autoComplete="address-line2" /></label>
            <label>City<input name="city" required maxLength={160} autoComplete="address-level2" /></label>
            <label>State / region<input name="region" maxLength={160} autoComplete="address-level1" /></label>
            <label>Postal code<input name="postal_code" maxLength={160} autoComplete="postal-code" /></label>
            <label>Country (ISO-2)
              <select name="country" required autoComplete="country" defaultValue="TT">
                {ISO_COUNTRIES.map((country) => <option value={country.code} key={country.code}>{country.name} ({country.code})</option>)}
              </select>
            </label>
            {preferences.order_notes_enabled && <label className="checkout-wide">Order notes (optional)<textarea name="order_notes" maxLength={1000} rows={3} placeholder="Delivery instructions or a note for the merchant" /></label>}
          </div>
        </section>

        <section className="checkout-section">
          <span className="checkout-kicker">04 / SHIPPING & PAYMENT</span>
          <h2>Choose how to receive and pay</h2>
          {shippingMethods.length === 0 ? (
            <p className="checkout-warning">This store has not configured any shipping methods yet. Checkout is unavailable.</p>
          ) : (
            <div className="checkout-fields">
              <label className="checkout-wide">Shipping method
                <select name="shipping_method_code" value={shippingCode} onChange={(event) => setShippingCode(event.target.value)} required>
                  {shippingMethods.map((method) => (
                    <option value={method.code} key={method.code}>
                      {method.name} · {formatMoney(method.rate_minor, method.currency)} · {method.estimated_days_min}–{method.estimated_days_max} days
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          {providers.length === 0 ? (
            <p className="checkout-warning">Online payments are not configured for this deployment. No charge can be made.</p>
          ) : (
            <div className="checkout-fields">
              <label className="checkout-wide">Payment method
                <select name="provider_code" value={providerCode} onChange={(event) => { setProviderCode(event.target.value); setWalletCode(''); setFlowType(''); }} required>
                  {providers.map((provider) => (
                    <option value={provider.code} key={provider.code}>{provider.label} ({provider.mode})</option>
                  ))}
                </select>
              </label>
            </div>
          )}
          <div className="checkout-fields">
            <label className="checkout-wide">Promotion code (optional)<input name="promotion_code" maxLength={40} autoComplete="off" placeholder="WEEKEND10" /><small>Leave empty to check for an eligible automatic offer. The final discount is calculated on the server.</small></label>
            <label>Customer country (ISO-2)
              <select name="customer_country_select" value={customerCountry} onChange={(event) => setCustomerCountry(event.target.value)} required>
                {countryOptions.map((country) => <option value={country} key={country}>{country}</option>)}
              </select>
            </label>
          </div>
          {walletsForProvider.length > 0 && <div className="checkout-fields">
            <label className="checkout-wide">External wallet (optional)
              <select value={walletCode} onChange={(event) => { setWalletCode(event.target.value); setFlowType(''); }}>
                <option value="">No external wallet</option>
                {walletsForProvider.map((wallet) => <option value={wallet.code} key={wallet.code}>{wallet.name} · {wallet.status.replaceAll('_', ' ')}</option>)}
              </select>
            </label>
            {selectedWallet && <label>Wallet flow
              <select value={flowType} onChange={(event) => setFlowType(event.target.value)} required={Boolean(walletCode)}>
                <option value="">Select a flow</option>
                {selectedWallet.flows.map((flow) => <option value={flow} key={flow}>{flow.replaceAll('_', ' ')}</option>)}
              </select>
            </label>}
          </div>}
          {selectedWallet && <p className="checkout-honesty">
            {selectedWallet.name} is an external provider wallet, not VENDORA stored value. Eligibility is checked again on the server using merchant country, customer country and currency.
          </p>}
          {preferences.terms_url && <p className="checkout-honesty"><a href={preferences.terms_url} target="_blank" rel="noreferrer">Read the store terms ↗</a></p>}
          <p className="checkout-honesty">
            Prices, shipping rates, tax and stock are recalculated securely on the server. An order is marked paid only after a signed payment-provider webhook is verified — never by this page or a browser redirect.
          </p>
        </section>

        <button className="checkout-submit" type="submit" disabled={!ready}>Continue to secure payment ↗</button>
      </form>

      <aside className="checkout-summary">
        <span className="checkout-kicker">ORDER SUMMARY</span>
        <h2>{storeName}</h2>
        <dl>
          <div><dt>Items</dt><dd>{currency ? formatMoney(subtotalMinor, currency) : '—'}</dd></div>
          <div><dt>Shipping</dt><dd>{shipping ? formatMoney(shipping.rate_minor, shipping.currency) : '—'}</dd></div>
          <div><dt>Estimated tax</dt><dd>{currency ? formatMoney(taxMinor, currency) : '—'}</dd></div>
          <div className="checkout-total"><dt>Estimated total</dt><dd>{currency ? formatMoney(totalMinor, currency) : '—'}</dd></div>
        </dl>
        <p>Your payment is collected on the provider&apos;s secure page. VENDORA never sees or stores card details.</p>
      </aside>
    </div>
  );
}
