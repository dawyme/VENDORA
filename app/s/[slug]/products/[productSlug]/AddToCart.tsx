'use client';

import Link from 'next/link';
import { useState } from 'react';
import { formatMoney } from '@/lib/commerce/format';
import { CART_STORAGE_KEY, type CartLine } from '../../checkout/CheckoutForm';

export type BuyableVariant = {
  variant_id: string;
  title: string;
  price_minor: number | null;
  currency: string;
  availability: string;
};

export function AddToCart({
  storeSlug,
  variants,
}: {
  storeSlug: string;
  variants: BuyableVariant[];
}) {
  const available = variants.filter((variant) => variant.availability !== 'out_of_stock' && variant.price_minor !== null);
  const [selected, setSelected] = useState(available[0]?.variant_id ?? variants[0]?.variant_id ?? '');
  const [quantity, setQuantity] = useState(1);
  const [added, setAdded] = useState(false);
  const chosen = variants.find((variant) => variant.variant_id === selected);

  const addToCart = () => {
    if (!selected) return;
    let cart: CartLine[] = [];
    try {
      const raw = window.localStorage.getItem(CART_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed)) cart = parsed.filter((line) => line && typeof line.variant_id === 'string' && Number.isInteger(line.quantity));
    } catch {
      cart = [];
    }
    const existing = cart.find((line) => line.variant_id === selected);
    const next = existing
      ? cart.map((line) => line.variant_id === selected ? { ...line, quantity: Math.min(10000, line.quantity + quantity) } : line)
      : [...cart, { variant_id: selected, quantity }].slice(0, 100);
    try { window.localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
    setAdded(true);
  };

  if (variants.length === 0 || available.length === 0) {
    return <div className="shop-checkout-notice"><strong>Checkout unavailable.</strong><p>This product has no purchasable variants yet.</p></div>;
  }

  return (
    <div className="shop-buy-box">
      <label htmlFor="buy-variant">Choose an option</label>
      <select id="buy-variant" value={selected} onChange={(event) => { setSelected(event.target.value); setAdded(false); }}>
        {variants.map((variant) => (
          <option value={variant.variant_id} key={variant.variant_id} disabled={variant.availability === 'out_of_stock'}>
            {variant.title} · {formatMoney(variant.price_minor, variant.currency)}{variant.availability === 'out_of_stock' ? ' (out of stock)' : ''}
          </option>
        ))}
      </select>
      <div className="shop-buy-actions">
        <label htmlFor="buy-quantity">Qty</label>
        <input
          id="buy-quantity"
          type="number"
          min={1}
          max={100}
          value={quantity}
          onChange={(event) => setQuantity(Math.max(1, Math.min(100, Number(event.target.value) || 1)))}
        />
        <button type="button" onClick={addToCart} disabled={!chosen || chosen.availability === 'out_of_stock'}>Add to bag</button>
      </div>
      {added && (
        <p className="shop-cart-confirmation" role="status">
          Added to your bag. <Link href={`/s/${storeSlug}/checkout`}>Go to checkout ↗</Link>
        </p>
      )}
      <p className="shop-buy-note">Payments are completed with a verified provider. No card details are stored by VENDORA.</p>
    </div>
  );
}
