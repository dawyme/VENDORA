import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkoutTotals } from '../lib/payments/checkout-totals.ts';

const shippingMethods = [{ code: 'standard', name: 'Standard', description: '', rate_minor: 500, currency: 'USD', estimated_days_min: 2, estimated_days_max: 7 }];

test('checkout totals handle an empty cart without inventing a currency or total', () => {
  const result = checkoutTotals({ lines: [], variantMap: new Map(), shippingCode: 'standard', shippingMethods, taxRateBps: 1000 });
  assert.equal(result.currency, null);
  assert.equal(result.subtotalMinor, 0);
  assert.equal(result.totalMinor, 0);
  assert.equal(result.currencyMismatch, false);
});

test('checkout totals do not combine mixed-currency carts', () => {
  const variantMap = new Map([
    ['usd', { product: {}, variant: { currency: 'USD', price_minor: 1000 } }],
    ['eur', { product: {}, variant: { currency: 'EUR', price_minor: 2000 } }],
  ]);
  const result = checkoutTotals({
    lines: [{ variant_id: 'usd', quantity: 2 }, { variant_id: 'eur', quantity: 1 }],
    variantMap, shippingCode: 'standard', shippingMethods, taxRateBps: 1000,
  });
  assert.equal(result.currency, null);
  assert.equal(result.subtotalMinor, 0);
  assert.equal(result.totalMinor, 0);
  assert.equal(result.currencyMismatch, true);
});

test('checkout totals include tax only within one currency', () => {
  const variantMap = new Map([['usd', { product: {}, variant: { currency: 'USD', price_minor: 1000 } }]]);
  const result = checkoutTotals({ lines: [{ variant_id: 'usd', quantity: 2 }], variantMap, shippingCode: 'standard', shippingMethods, taxRateBps: 1000 });
  assert.equal(result.currency, 'USD');
  assert.equal(result.subtotalMinor, 2000);
  assert.equal(result.taxMinor, 200);
  assert.equal(result.totalMinor, 2700);
  assert.equal(result.currencyMismatch, false);
});
