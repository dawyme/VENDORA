import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateCheckoutInput } from '../lib/payments/validation.ts';
import { ISO_COUNTRY_CODES } from '../lib/commerce/countries.ts';

const input = () => ({
  storeSlug: 'workflow-shop',
  itemsJson: JSON.stringify([{ variant_id: '10000000-0000-4000-8000-000000000018', quantity: 1 }]),
  buyerEmail: 'buyer@example.test',
  buyerName: 'Jordan Buyer',
  shippingMethodCode: 'standard',
  providerCode: 'sandbox',
  idempotencyKey: 'checkout-validation-key',
  address: { line1: '12 Garden Lane', city: 'Port of Spain', region: 'Port of Spain', postal_code: '100101', country: 'TT' },
});

test('checkout validation carries phone and order notes without floating-point or HTML conversion', () => {
  const result = validateCheckoutInput({ ...input(), buyerPhone: '+1 868 555 0101', orderNotes: 'Leave at reception' });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.data.buyerPhone, '+1 868 555 0101');
    assert.equal(result.data.orderNotes, 'Leave at reception');
  }
});

test('checkout validation rejects malformed phone numbers and oversized notes', () => {
  assert.equal(validateCheckoutInput({ ...input(), buyerPhone: 'not-a-phone' }).ok, false);
  assert.equal(validateCheckoutInput({ ...input(), orderNotes: 'x'.repeat(1001) }).ok, false);
});

test('shipping address uses an ISO-2 dropdown and normalizes its country value', () => {
  const formSource = readFileSync(new URL('../app/s/[slug]/checkout/CheckoutForm.tsx', import.meta.url), 'utf8');
  assert.match(formSource, /<select name="country"/);
  assert.doesNotMatch(formSource, /<input name="country"/);
  assert.equal(ISO_COUNTRY_CODES.length, 249);
  assert.equal(new Set(ISO_COUNTRY_CODES).size, ISO_COUNTRY_CODES.length);
  assert.ok(ISO_COUNTRY_CODES.every((code) => /^[A-Z]{2}$/.test(code)));

  const normalized = validateCheckoutInput({ ...input(), address: { ...input().address, country: 'tt' } });
  assert.equal(normalized.ok, true);
  if (normalized.ok) assert.equal(normalized.data.shippingAddress.country, 'TT');
  const legacyName = validateCheckoutInput({ ...input(), address: { ...input().address, country: 'Trinidad and Tobago' } });
  assert.equal(legacyName.ok, true);
  if (legacyName.ok) assert.equal(legacyName.data.shippingAddress.country, 'TT');
  assert.equal(validateCheckoutInput({ ...input(), address: { ...input().address, country: 'ZZ' } }).ok, false);
});
