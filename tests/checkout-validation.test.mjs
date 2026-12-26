import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateCheckoutInput } from '../lib/payments/validation.ts';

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
