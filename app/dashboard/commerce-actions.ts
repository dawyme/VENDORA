'use server';

import { randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireMerchant } from '@/lib/merchant';
import { isUuid, parsePriceToMinor, sanitizeNextError } from '@/lib/commerce/format';
import { PRODUCT_IMAGES_BUCKET } from '@/lib/commerce/images';
import { parseProductOptionsInput, validateCustomerPayload, validateProductPayload, validateSku } from '@/lib/commerce/validation';

function field(form: FormData, key: string): string {
  return String(form.get(key) ?? '').trim();
}

function redirectWith(path: string, message: string, kind: 'message' | 'saved' = 'message'): never {
  const sep = path.includes('?') ? '&' : '?';
  redirect(`${path}${sep}${kind}=${encodeURIComponent(message)}`);
}

function assertManager(role: string, backPath: string) {
  if (role !== 'owner' && role !== 'admin') {
    redirectWith(backPath, 'Only a workspace owner or admin can perform this action.');
  }
}

export async function saveProductAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const productId = field(form, 'product_id') || null;
  const backPath = productId ? `/dashboard/products/${productId}` : '/dashboard/products/new';
  assertManager(role, productId ? `/dashboard/products/${productId}` : '/dashboard/products');
  if (productId && !isUuid(productId)) redirectWith('/dashboard/products', 'Invalid product identifier.');

  const parsed = validateProductPayload({
    storeId: field(form, 'store_id'),
    name: field(form, 'name'),
    slug: field(form, 'slug'),
    description: String(form.get('description') ?? '').trim(),
    sku: field(form, 'sku'),
    price: field(form, 'price'),
    compareAtPrice: field(form, 'compare_at_price'),
    currency: field(form, 'currency') || 'USD',
    lowStockThreshold: field(form, 'low_stock_threshold') || '5',
    trackInventory: form.getAll('track_inventory').includes('true'),
  });
  if (!parsed.ok) redirectWith(backPath, parsed.error);

  const { data: savedId, error } = await client.rpc('save_product', {
    p_product_id: productId,
    p_organization_id: organizationId,
    p_store_id: parsed.data.storeId,
    p_name: parsed.data.name,
    p_slug: parsed.data.slug,
    p_description: parsed.data.description,
    p_sku: parsed.data.sku,
    p_price_minor: parsed.data.priceMinor,
    p_compare_at_price_minor: parsed.data.compareAtPriceMinor,
    p_currency: parsed.data.currency,
    p_low_stock_threshold: parsed.data.lowStockThreshold,
    p_track_inventory: parsed.data.trackInventory,
  });

  if (error || !savedId) {
    redirectWith(backPath, sanitizeNextError(error, 'Could not save product. Check your fields and try again.'));
  }

  revalidatePath('/dashboard');
  revalidatePath('/dashboard/products');
  revalidatePath(`/dashboard/products/${savedId}`);
  revalidatePath('/dashboard/inventory');
  revalidatePath('/dashboard/plan');
  redirectWith(`/dashboard/products/${savedId}`, productId ? 'Product updated.' : 'Product created as a private draft.', 'saved');
}

export async function setProductStatusAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const productId = field(form, 'product_id');
  const nextStatus = field(form, 'status');
  const backPath = isUuid(productId) ? `/dashboard/products/${productId}` : '/dashboard/products';
  assertManager(role, backPath);
  if (!isUuid(productId) || !['draft', 'published', 'archived'].includes(nextStatus)) {
    redirectWith(backPath, 'Invalid product status request.');
  }

  const { error } = await client.rpc('set_product_status', {
    p_product_id: productId,
    p_organization_id: organizationId,
    p_status: nextStatus,
  });
  if (error) redirectWith(backPath, sanitizeNextError(error, 'Could not update product status.'));

  const storeSlug = field(form, 'store_slug');
  if (storeSlug) revalidatePath(`/s/${storeSlug}`);
  revalidatePath('/dashboard');
  revalidatePath('/dashboard/products');
  revalidatePath(backPath);
  revalidatePath('/dashboard/inventory');
  revalidatePath('/dashboard/plan');
  redirectWith(backPath, `Product status updated to ${nextStatus}.`, 'saved');
}

export async function saveProductOptionsAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const productId = field(form, 'product_id');
  if (!isUuid(productId)) redirectWith('/dashboard/products', 'Invalid product identifier.');
  const backPath = `/dashboard/products/${productId}`;
  assertManager(role, backPath);

  const parsed = parseProductOptionsInput(String(form.get('options_text') ?? ''));
  if (!parsed.ok) redirectWith(backPath, parsed.error);

  const { error } = await client.rpc('save_product_options', {
    p_product_id: productId,
    p_organization_id: organizationId,
    p_options: parsed.options,
  });
  if (error) redirectWith(backPath, sanitizeNextError(error, 'Could not save product options.'));

  revalidatePath(backPath);
  redirectWith(backPath, 'Product options saved.', 'saved');
}

export async function saveProductVariantAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const productId = field(form, 'product_id');
  const variantId = field(form, 'variant_id') || null;
  if (!isUuid(productId)) redirectWith('/dashboard/products', 'Invalid product identifier.');
  const backPath = `/dashboard/products/${productId}`;
  assertManager(role, backPath);
  if (variantId && !isUuid(variantId)) redirectWith(backPath, 'Invalid variant identifier.');

  const title = field(form, 'title');
  if (title.length < 1 || title.length > 160) redirectWith(backPath, 'Variant title must be 1–160 characters.');
  const sku = validateSku(field(form, 'sku'));
  if (!sku.ok) redirectWith(backPath, sku.error);
  const price = parsePriceToMinor(field(form, 'price'), { allowEmpty: true });
  if (!price.ok) redirectWith(backPath, price.error);
  const compareAt = parsePriceToMinor(field(form, 'compare_at_price'), { allowEmpty: true });
  if (!compareAt.ok) redirectWith(backPath, compareAt.error);
  const currency = (field(form, 'currency') || 'USD').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) redirectWith(backPath, 'Currency must be a 3-letter ISO code.');
  const lowStock = Number.parseInt(field(form, 'low_stock_threshold') || '5', 10);
  if (!Number.isInteger(lowStock) || lowStock < 0 || lowStock > 100000) {
    redirectWith(backPath, 'Low-stock threshold must be between 0 and 100,000.');
  }
  const allowBackorder = form.get('allow_backorder') === 'true';
  const isDefault = form.get('is_default') === 'true' ? true : variantId ? null : false;
  const optionValueIds = form.getAll('option_value_ids').map(String).filter((id) => isUuid(id));

  if (!variantId) {
    const initialStockRaw = field(form, 'initial_stock') || '0';
    const initialStock = Number.parseInt(initialStockRaw, 10);
    if (!Number.isInteger(initialStock) || initialStock < 0 || initialStock > 1000000) {
      redirectWith(backPath, 'Initial stock must be a non-negative integer.');
    }
    const idempotencyKey = field(form, 'idempotency_key') || randomUUID();
    const { error } = await client.rpc('create_product_variant_with_stock', {
      p_organization_id: organizationId,
      p_product_id: productId,
      p_title: title,
      p_sku: sku.value,
      p_price_minor: price.value,
      p_compare_at_price_minor: compareAt.value,
      p_currency: currency,
      p_initial_stock: initialStock,
      p_low_stock_threshold: lowStock,
      p_allow_backorder: allowBackorder,
      p_is_default: Boolean(isDefault),
      p_option_value_ids: optionValueIds,
      p_idempotency_key: idempotencyKey,
    });
    if (error) redirectWith(backPath, sanitizeNextError(error, 'Could not create variant.'));
  } else {
    const { error } = await client.rpc('save_product_variant', {
      p_variant_id: variantId,
      p_organization_id: organizationId,
      p_product_id: productId,
      p_title: title,
      p_sku: sku.value,
      p_price_minor: price.value,
      p_compare_at_price_minor: compareAt.value,
      p_currency: currency,
      p_low_stock_threshold: lowStock,
      p_allow_backorder: allowBackorder,
      p_is_default: isDefault,
      p_option_value_ids: optionValueIds,
    });
    if (error) redirectWith(backPath, sanitizeNextError(error, 'Could not update variant.'));
  }

  revalidatePath(backPath);
  revalidatePath('/dashboard/inventory');
  revalidatePath('/dashboard/products');
  redirectWith(backPath, variantId ? 'Variant updated.' : 'Variant added.', 'saved');
}

export async function setProductVariantStatusAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const productId = field(form, 'product_id');
  const variantId = field(form, 'variant_id');
  const nextStatus = field(form, 'status');
  const backPath = isUuid(productId) ? `/dashboard/products/${productId}` : '/dashboard/products';
  assertManager(role, backPath);
  if (!isUuid(variantId) || !['active', 'archived'].includes(nextStatus)) {
    redirectWith(backPath, 'Invalid variant status request.');
  }
  const { error } = await client.rpc('set_product_variant_status', {
    p_variant_id: variantId,
    p_organization_id: organizationId,
    p_status: nextStatus,
  });
  if (error) redirectWith(backPath, sanitizeNextError(error, 'Could not update variant status.'));
  revalidatePath(backPath);
  revalidatePath('/dashboard/inventory');
  redirectWith(backPath, `Variant ${nextStatus === 'archived' ? 'archived' : 'restored'}.`, 'saved');
}

export async function removeProductImageAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const productId = field(form, 'product_id');
  const imageId = field(form, 'image_id');
  const backPath = isUuid(productId) ? `/dashboard/products/${productId}` : '/dashboard/products';
  assertManager(role, backPath);
  if (!isUuid(imageId)) redirectWith(backPath, 'Invalid image identifier.');

  const { data: storagePath, error } = await client.rpc('remove_product_image', {
    p_image_id: imageId,
    p_organization_id: organizationId,
  });
  if (error) redirectWith(backPath, sanitizeNextError(error, 'Could not remove image.'));
  if (typeof storagePath === 'string' && storagePath) {
    await client.storage.from(PRODUCT_IMAGES_BUCKET).remove([storagePath]);
  }
  revalidatePath(backPath);
  revalidatePath('/dashboard/plan');
  redirectWith(backPath, 'Image removed.', 'saved');
}

export async function setPrimaryProductImageAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const productId = field(form, 'product_id');
  const imageId = field(form, 'image_id');
  const backPath = isUuid(productId) ? `/dashboard/products/${productId}` : '/dashboard/products';
  assertManager(role, backPath);
  if (!isUuid(productId) || !isUuid(imageId)) redirectWith(backPath, 'Invalid image selection.');

  const { data: images, error: listError } = await client
    .from('product_images')
    .select('id, sort_order')
    .eq('product_id', productId)
    .eq('organization_id', organizationId)
    .order('sort_order', { ascending: true });
  if (listError || !images?.length) redirectWith(backPath, 'Could not load product images.');

  const ordered = [imageId, ...images.filter((img) => img.id !== imageId).map((img) => img.id)];
  const { error } = await client.rpc('reorder_product_images', {
    p_organization_id: organizationId,
    p_product_id: productId,
    p_image_ids: ordered,
  });
  if (error) redirectWith(backPath, sanitizeNextError(error, 'Could not update primary image.'));
  revalidatePath(backPath);
  redirectWith(backPath, 'Primary image updated.', 'saved');
}

export async function adjustInventoryAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const returnTo = field(form, 'return_to').startsWith('/dashboard/') ? field(form, 'return_to') : '/dashboard/inventory';
  assertManager(role, returnTo);

  const variantId = field(form, 'variant_id');
  const delta = Number.parseInt(field(form, 'delta'), 10);
  const reason = field(form, 'reason');
  const note = field(form, 'note');
  const idempotencyKey = field(form, 'idempotency_key') || `inv-${randomUUID()}`;

  if (!isUuid(variantId) || !Number.isInteger(delta) || delta === 0) {
    redirectWith(returnTo, 'Enter a valid non-zero stock adjustment.');
  }

  const { error } = await client.rpc('adjust_variant_inventory', {
    p_organization_id: organizationId,
    p_variant_id: variantId,
    p_delta: delta,
    p_reason: reason,
    p_idempotency_key: idempotencyKey,
    p_note: note,
  });
  if (error) redirectWith(returnTo, sanitizeNextError(error, 'Could not adjust stock.'));

  revalidatePath('/dashboard');
  revalidatePath('/dashboard/inventory');
  revalidatePath('/dashboard/products');
  revalidatePath(returnTo);
  redirectWith(returnTo, `Inventory updated (${delta > 0 ? `+${delta}` : delta}).`, 'saved');
}

export async function setExactStockAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const returnTo = field(form, 'return_to').startsWith('/dashboard/') ? field(form, 'return_to') : '/dashboard/inventory';
  assertManager(role, returnTo);

  const variantId = field(form, 'variant_id');
  const target = Number.parseInt(field(form, 'target_quantity'), 10);
  const reason = field(form, 'reason') || 'correction';
  const note = field(form, 'note');
  const idempotencyKey = field(form, 'idempotency_key') || `invset-${randomUUID()}`;

  if (!isUuid(variantId) || !Number.isInteger(target) || target < 0) {
    redirectWith(returnTo, 'Enter a valid non-negative stock quantity.');
  }

  const { error } = await client.rpc('set_variant_stock_quantity', {
    p_organization_id: organizationId,
    p_variant_id: variantId,
    p_target_quantity: target,
    p_reason: reason,
    p_idempotency_key: idempotencyKey,
    p_note: note,
  });
  if (error) redirectWith(returnTo, sanitizeNextError(error, 'Could not update stock count.'));

  revalidatePath('/dashboard');
  revalidatePath('/dashboard/inventory');
  revalidatePath(returnTo);
  redirectWith(returnTo, `Stock count set to ${target}.`, 'saved');
}

export async function saveCustomerAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const customerId = field(form, 'customer_id') || null;
  const backPath = customerId && isUuid(customerId) ? `/dashboard/customers/${customerId}` : '/dashboard/customers';
  assertManager(role, '/dashboard/customers');
  if (customerId && !isUuid(customerId)) redirectWith('/dashboard/customers', 'Invalid customer identifier.');

  const parsed = validateCustomerPayload({
    fullName: field(form, 'full_name'),
    email: field(form, 'email'),
    phone: field(form, 'phone'),
    notes: String(form.get('notes') ?? '').trim(),
    address: {
      line1: field(form, 'address_line1'),
      line2: field(form, 'address_line2'),
      city: field(form, 'address_city'),
      region: field(form, 'address_region'),
      postal_code: field(form, 'address_postal_code'),
      country: field(form, 'address_country'),
    },
  });
  if (!parsed.ok) redirectWith(backPath, parsed.error);

  const { data: savedId, error } = await client.rpc('save_customer', {
    p_customer_id: customerId,
    p_organization_id: organizationId,
    p_full_name: parsed.data.fullName,
    p_email: parsed.data.email,
    p_phone: parsed.data.phone,
    p_shipping_address: parsed.data.shippingAddress,
    p_notes: parsed.data.notes,
  });
  if (error || !savedId) redirectWith(backPath, sanitizeNextError(error, 'Could not save customer record.'));

  revalidatePath('/dashboard/customers');
  revalidatePath(`/dashboard/customers/${savedId}`);
  redirectWith(`/dashboard/customers/${savedId}`, customerId ? 'Customer record updated.' : 'Customer added.', 'saved');
}

export async function setCustomerStatusAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const customerId = field(form, 'customer_id');
  const status = field(form, 'status');
  const backPath = isUuid(customerId) ? `/dashboard/customers/${customerId}` : '/dashboard/customers';
  assertManager(role, backPath);
  if (!isUuid(customerId) || !['active', 'archived'].includes(status)) redirectWith(backPath, 'Invalid status request.');

  const { error } = await client.rpc('set_customer_status', {
    p_customer_id: customerId,
    p_organization_id: organizationId,
    p_status: status,
  });
  if (error) redirectWith(backPath, sanitizeNextError(error, 'Could not update customer status.'));

  revalidatePath('/dashboard/customers');
  revalidatePath(backPath);
  redirectWith(backPath, `Customer ${status === 'archived' ? 'archived' : 'restored'}.`, 'saved');
}

export async function createOrderAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  assertManager(role, '/dashboard/orders');

  const storeId = field(form, 'store_id');
  const customerId = field(form, 'customer_id') || null;
  const status = field(form, 'status') === 'draft' ? 'draft' : 'pending';
  const reserveInventory = form.get('reserve_inventory') !== 'false';
  const idempotencyKey = field(form, 'idempotency_key');
  const notes = String(form.get('notes') ?? '').trim();
  const rawItems = String(form.get('items_json') ?? '[]');

  if (!isUuid(storeId)) redirectWith('/dashboard/orders/new', 'Select a store for this order.');
  if (customerId && !isUuid(customerId)) redirectWith('/dashboard/orders/new', 'Select a valid customer.');
  if (idempotencyKey.length < 8 || idempotencyKey.length > 160) {
    redirectWith('/dashboard/orders/new', 'Missing submission idempotency key. Reload the form and try again.');
  }

  let items: Array<{ variant_id: string; quantity: number }>;
  try {
    const parsed = JSON.parse(rawItems);
    if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 100) {
      redirectWith('/dashboard/orders/new', 'Add at least one variant line item.');
    }
    items = parsed.map((entry) => ({
      variant_id: String(entry?.variant_id ?? ''),
      quantity: Number.parseInt(String(entry?.quantity ?? '0'), 10),
    }));
    if (items.some((item) => !isUuid(item.variant_id) || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 10000)) {
      redirectWith('/dashboard/orders/new', 'Each order line item requires a valid variant and quantity (1–10,000).');
    }
  } catch {
    redirectWith('/dashboard/orders/new', 'Could not parse order line items.');
  }

  const tax = parsePriceToMinor(field(form, 'tax') || '0', { allowEmpty: true });
  const shipping = parsePriceToMinor(field(form, 'shipping') || '0', { allowEmpty: true });
  const discount = parsePriceToMinor(field(form, 'discount') || '0', { allowEmpty: true });
  if (!tax.ok) redirectWith('/dashboard/orders/new', tax.error);
  if (!shipping.ok) redirectWith('/dashboard/orders/new', shipping.error);
  if (!discount.ok) redirectWith('/dashboard/orders/new', discount.error);

  const { data, error } = await client.rpc('create_order', {
    p_organization_id: organizationId,
    p_store_id: storeId,
    p_customer_id: customerId,
    p_status: status,
    p_items: items,
    p_tax_minor: tax.value ?? 0,
    p_shipping_minor: shipping.value ?? 0,
    p_discount_minor: discount.value ?? 0,
    p_notes: notes,
    p_idempotency_key: idempotencyKey,
    p_reserve_inventory: reserveInventory,
  });

  const created = data as { order_id?: string; replayed?: boolean } | null;
  if (error || !created?.order_id) {
    redirectWith('/dashboard/orders/new', sanitizeNextError(error, 'Could not create order. Check inventory and try again.'));
  }

  revalidatePath('/dashboard');
  revalidatePath('/dashboard/orders');
  revalidatePath('/dashboard/inventory');
  revalidatePath('/dashboard/plan');
  if (customerId) revalidatePath(`/dashboard/customers/${customerId}`);
  redirectWith(
    `/dashboard/orders/${created.order_id}`,
    created.replayed ? 'Existing order returned (duplicate submission prevented).' : 'Unpaid order record created.',
    'saved',
  );
}

export async function transitionOrderStatusAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const orderId = field(form, 'order_id');
  const toStatus = field(form, 'to_status');
  const note = field(form, 'note');
  const backPath = isUuid(orderId) ? `/dashboard/orders/${orderId}` : '/dashboard/orders';
  assertManager(role, backPath);
  if (!isUuid(orderId) || !['draft', 'pending', 'confirmed', 'fulfilled', 'cancelled'].includes(toStatus)) {
    redirectWith(backPath, 'Invalid status transition.');
  }

  const { error } = await client.rpc('transition_order_status', {
    p_organization_id: organizationId,
    p_order_id: orderId,
    p_to_status: toStatus,
    p_note: note,
  });
  if (error) redirectWith(backPath, sanitizeNextError(error, 'Could not update order status.'));

  revalidatePath('/dashboard/orders');
  revalidatePath(backPath);
  revalidatePath('/dashboard/inventory');
  redirectWith(backPath, `Order moved to ${toStatus}. Payment status is changed only by verified provider webhooks, refund confirmations, or an authorized payment-review acceptance.`, 'saved');
}

export async function acceptPaymentReviewAction(form: FormData) {
  const { client, role } = await requireMerchant();
  const reviewFlagId = field(form, 'review_flag_id');
  const orderId = field(form, 'order_id');
  const backPath = isUuid(orderId) ? `/dashboard/orders/${orderId}` : '/dashboard/orders';
  assertManager(role, backPath);
  if (!isUuid(reviewFlagId) || !isUuid(orderId)) redirectWith(backPath, 'Select a valid payment review.');

  const { data, error } = await client.rpc('accept_payment_review_flag', {
    p_review_flag_id: reviewFlagId,
    p_note: field(form, 'note'),
  });
  if (error || !data || typeof data !== 'object') {
    redirectWith(backPath, sanitizeNextError(error, 'Could not accept the payment review.'));
  }
  const result = data as { order_id?: string; replayed?: boolean };
  if (result.order_id && result.order_id !== orderId) {
    redirectWith('/dashboard/orders', 'The payment review belongs to a different order.');
  }
  revalidatePath('/dashboard/orders');
  revalidatePath(backPath);
  revalidatePath('/dashboard/inventory');
  redirectWith(backPath, result.replayed
    ? 'This payment review was already accepted; stock was not changed again.'
    : 'Order accepted after the captured payment and stock reservation were verified.', 'saved');
}
