'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireMerchant } from '@/lib/merchant';
import { isUuid, parsePriceToMinor, sanitizeNextError } from '@/lib/commerce/format';
import { PRODUCT_IMAGES_BUCKET } from '@/lib/commerce/images';

function field(form: FormData, key: string): string {
  return String(form.get(key) ?? '').trim();
}

function redirectWith(path: string, message: string, kind: 'message' | 'saved' = 'message'): never {
  const separator = path.includes('?') ? '&' : '?';
  redirect(`${path}${separator}${kind}=${encodeURIComponent(message)}`);
}

function assertManager(role: string, backPath: string) {
  if (role !== 'owner' && role !== 'admin') redirectWith(backPath, 'Only a workspace owner or admin can perform this action.');
}

function integer(value: string, fallback = 0): number | null {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : null;
}

function revalidateContent() {
  for (const path of ['/dashboard', '/dashboard/collections', '/dashboard/pages', '/dashboard/navigation', '/dashboard/products', '/dashboard/shipping', '/dashboard/stores']) revalidatePath(path);
}

export async function saveCollectionAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const collectionId = field(form, 'collection_id') || null;
  const backPath = collectionId && isUuid(collectionId) ? `/dashboard/collections/${collectionId}` : '/dashboard/collections';
  assertManager(role, backPath);
  if (collectionId && !isUuid(collectionId)) redirectWith('/dashboard/collections', 'Invalid collection identifier.');
  const minimum = parsePriceToMinor(field(form, 'price_min') || '', { allowEmpty: true });
  const maximum = parsePriceToMinor(field(form, 'price_max') || '', { allowEmpty: true });
  if (!minimum.ok || !maximum.ok) redirectWith(backPath, 'Collection price rules must be valid non-negative amounts.');
  const position = integer(field(form, 'position'));
  if (position === null || position < 0) redirectWith(backPath, 'Collection position must be a non-negative integer.');
  const rule: Record<string, string | number> = { product_status: field(form, 'product_status') || 'any' };
  if (minimum.value !== null) rule.price_min_minor = minimum.value;
  if (maximum.value !== null) rule.price_max_minor = maximum.value;
  if (field(form, 'sku_prefix')) rule.sku_prefix = field(form, 'sku_prefix');
  if (field(form, 'name_contains')) rule.name_contains = field(form, 'name_contains');
  const { data, error } = await client.rpc('save_collection', {
    p_collection_id: collectionId,
    p_organization_id: organizationId,
    p_store_id: field(form, 'store_id'),
    p_name: field(form, 'name'),
    p_slug: field(form, 'slug'),
    p_description: field(form, 'description'),
    p_kind: field(form, 'kind') || 'manual',
    p_rule: rule,
    p_status: field(form, 'status') || 'draft',
    p_position: position,
  });
  if (error || !data) redirectWith(backPath, sanitizeNextError(error, 'Could not save this collection.'));
  revalidateContent();
  redirectWith(`/dashboard/collections/${data}`, collectionId ? 'Collection updated.' : 'Collection created as a draft.', 'saved');
}

export async function setCollectionStatusAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const collectionId = field(form, 'collection_id');
  const backPath = isUuid(collectionId) ? `/dashboard/collections/${collectionId}` : '/dashboard/collections';
  assertManager(role, backPath);
  const status = field(form, 'status');
  if (!isUuid(collectionId) || !['draft', 'published'].includes(status)) redirectWith(backPath, 'Invalid collection status request.');
  const { error } = await client.rpc('set_collection_status', { p_collection_id: collectionId, p_organization_id: organizationId, p_status: status });
  if (error) redirectWith(backPath, sanitizeNextError(error, 'Could not update the collection.'));
  revalidateContent();
  redirectWith(backPath, `Collection ${status === 'published' ? 'published' : 'moved to draft'}.`, 'saved');
}

export async function deleteCollectionAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const collectionId = field(form, 'collection_id');
  assertManager(role, '/dashboard/collections');
  if (!isUuid(collectionId)) redirectWith('/dashboard/collections', 'Invalid collection identifier.');
  const { error } = await client.rpc('delete_collection', { p_collection_id: collectionId, p_organization_id: organizationId });
  if (error) redirectWith('/dashboard/collections', sanitizeNextError(error, 'Could not delete this collection.'));
  revalidateContent();
  redirectWith('/dashboard/collections', 'Collection deleted. Products were not changed.', 'saved');
}

export async function saveCollectionProductsAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const collectionId = field(form, 'collection_id');
  const backPath = isUuid(collectionId) ? `/dashboard/collections/${collectionId}` : '/dashboard/collections';
  assertManager(role, backPath);
  if (!isUuid(collectionId)) redirectWith('/dashboard/collections', 'Invalid collection identifier.');
  const productIds = form.getAll('product_ids').map(String);
  if (productIds.some((id) => !isUuid(id)) || new Set(productIds).size !== productIds.length) redirectWith(backPath, 'Select each product only once.');
  const positions = productIds.map((id) => integer(field(form, `position_${id}`), 0));
  if (positions.some((value) => value === null || value < 0)) redirectWith(backPath, 'Product positions must be non-negative integers.');
  const { error } = await client.rpc('save_collection_products', {
    p_collection_id: collectionId,
    p_organization_id: organizationId,
    p_product_ids: productIds,
    p_positions: positions,
  });
  if (error) redirectWith(backPath, sanitizeNextError(error, 'Could not save collection products.'));
  revalidateContent();
  redirectWith(backPath, 'Collection products and sorting saved.', 'saved');
}

export async function savePageAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const pageId = field(form, 'page_id') || null;
  const backPath = pageId && isUuid(pageId) ? `/dashboard/pages?edit=${pageId}` : '/dashboard/pages';
  assertManager(role, backPath);
  if (pageId && !isUuid(pageId)) redirectWith('/dashboard/pages', 'Invalid page identifier.');
  const { data, error } = await client.rpc('save_storefront_page', {
    p_page_id: pageId,
    p_organization_id: organizationId,
    p_store_id: field(form, 'store_id'),
    p_slug: field(form, 'slug'),
    p_title: field(form, 'title'),
    p_body: String(form.get('body') ?? ''),
    p_seo_title: field(form, 'seo_title'),
    p_seo_description: field(form, 'seo_description'),
    p_status: field(form, 'status') || 'draft',
  });
  if (error || !data) redirectWith(backPath, sanitizeNextError(error, 'Could not save this page.'));
  revalidateContent();
  redirectWith('/dashboard/pages', pageId ? 'Page updated.' : 'Page created as a draft.', 'saved');
}

export async function setPageStatusAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const pageId = field(form, 'page_id');
  const backPath = '/dashboard/pages';
  assertManager(role, backPath);
  const status = field(form, 'status');
  if (!isUuid(pageId) || !['draft', 'published'].includes(status)) redirectWith(backPath, 'Invalid page status request.');
  const { error } = await client.rpc('set_storefront_page_status', { p_page_id: pageId, p_organization_id: organizationId, p_status: status });
  if (error) redirectWith(backPath, sanitizeNextError(error, 'Could not update this page.'));
  revalidateContent();
  redirectWith(backPath, `Page ${status === 'published' ? 'published' : 'unpublished'}.`, 'saved');
}

export async function deletePageAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const pageId = field(form, 'page_id');
  assertManager(role, '/dashboard/pages');
  if (!isUuid(pageId)) redirectWith('/dashboard/pages', 'Invalid page identifier.');
  const { error } = await client.rpc('delete_storefront_page', { p_page_id: pageId, p_organization_id: organizationId });
  if (error) redirectWith('/dashboard/pages', sanitizeNextError(error, 'Could not delete this page.'));
  revalidateContent();
  redirectWith('/dashboard/pages', 'Page deleted.', 'saved');
}

export async function saveNavigationMenuAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const menuId = field(form, 'menu_id') || null;
  const backPath = '/dashboard/navigation';
  assertManager(role, backPath);
  if (menuId && !isUuid(menuId)) redirectWith(backPath, 'Invalid navigation menu.');
  const { data, error } = await client.rpc('save_navigation_menu', {
    p_menu_id: menuId,
    p_organization_id: organizationId,
    p_store_id: field(form, 'store_id'),
    p_handle: field(form, 'handle'),
    p_title: field(form, 'title'),
    p_is_default: form.getAll('is_default').includes('true'),
    p_status: field(form, 'status') || 'draft',
  });
  if (error || !data) redirectWith(backPath, sanitizeNextError(error, 'Could not save this navigation menu.'));
  revalidateContent();
  redirectWith(backPath, menuId ? 'Navigation menu updated.' : 'Navigation menu created.', 'saved');
}

export async function setNavigationMenuStatusAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const menuId = field(form, 'menu_id');
  assertManager(role, '/dashboard/navigation');
  const status = field(form, 'status');
  if (!isUuid(menuId) || !['draft', 'published'].includes(status)) redirectWith('/dashboard/navigation', 'Invalid menu status request.');
  const { error } = await client.rpc('set_navigation_menu_status', { p_menu_id: menuId, p_organization_id: organizationId, p_status: status });
  if (error) redirectWith('/dashboard/navigation', sanitizeNextError(error, 'Could not update this menu.'));
  revalidateContent();
  redirectWith('/dashboard/navigation', `Menu ${status === 'published' ? 'published' : 'moved to draft'}.`, 'saved');
}

export async function deleteNavigationMenuAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const menuId = field(form, 'menu_id');
  assertManager(role, '/dashboard/navigation');
  if (!isUuid(menuId)) redirectWith('/dashboard/navigation', 'Invalid navigation menu.');
  const { error } = await client.rpc('delete_navigation_menu', { p_menu_id: menuId, p_organization_id: organizationId });
  if (error) redirectWith('/dashboard/navigation', sanitizeNextError(error, 'Could not delete this menu.'));
  revalidateContent();
  redirectWith('/dashboard/navigation', 'Navigation menu and its links deleted.', 'saved');
}

export async function saveNavigationLinkAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const linkId = field(form, 'link_id') || null;
  const parentId = field(form, 'parent_id') || null;
  assertManager(role, '/dashboard/navigation');
  if ((linkId && !isUuid(linkId)) || (parentId && !isUuid(parentId))) redirectWith('/dashboard/navigation', 'Invalid navigation link.');
  const position = integer(field(form, 'position'));
  if (position === null || position < 0) redirectWith('/dashboard/navigation', 'Link position must be a non-negative integer.');
  const { data, error } = await client.rpc('save_navigation_link', {
    p_link_id: linkId,
    p_menu_id: field(form, 'menu_id'),
    p_organization_id: organizationId,
    p_parent_id: parentId,
    p_label: field(form, 'label'),
    p_href: field(form, 'href'),
    p_position: position,
    p_status: field(form, 'status') || 'published',
  });
  if (error || !data) redirectWith('/dashboard/navigation', sanitizeNextError(error, 'Could not save this navigation link.'));
  revalidateContent();
  redirectWith('/dashboard/navigation', linkId ? 'Navigation link updated.' : 'Navigation link added.', 'saved');
}

export async function deleteNavigationLinkAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const linkId = field(form, 'link_id');
  assertManager(role, '/dashboard/navigation');
  if (!isUuid(linkId)) redirectWith('/dashboard/navigation', 'Invalid navigation link.');
  const { error } = await client.rpc('delete_navigation_link', { p_link_id: linkId, p_organization_id: organizationId });
  if (error) redirectWith('/dashboard/navigation', sanitizeNextError(error, 'Could not delete this link.'));
  revalidateContent();
  redirectWith('/dashboard/navigation', 'Navigation link deleted.', 'saved');
}

export async function duplicateProductAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const productId = field(form, 'product_id');
  assertManager(role, '/dashboard/products');
  if (!isUuid(productId)) redirectWith('/dashboard/products', 'Invalid product identifier.');
  const { data, error } = await client.rpc('duplicate_product', { p_product_id: productId, p_organization_id: organizationId });
  if (error || !data) redirectWith(`/dashboard/products/${productId}`, sanitizeNextError(error, 'Could not duplicate this product.'));
  revalidateContent();
  redirectWith(`/dashboard/products/${data}`, 'Product duplicated as a private draft. Inventory starts at zero.', 'saved');
}

export async function deleteProductAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const productId = field(form, 'product_id');
  assertManager(role, '/dashboard/products');
  if (!isUuid(productId)) redirectWith('/dashboard/products', 'Invalid product identifier.');
  const { data, error } = await client.rpc('delete_product', { p_product_id: productId, p_organization_id: organizationId });
  if (error) redirectWith(`/dashboard/products/${productId}`, sanitizeNextError(error, 'Could not delete this product. Archive it if it has order history.'));
  const paths = Array.isArray(data) ? data.filter((path): path is string => typeof path === 'string') : [];
  if (paths.length) await client.storage.from(PRODUCT_IMAGES_BUCKET).remove(paths);
  revalidateContent();
  redirectWith('/dashboard/products', 'Product deleted. Products with order history must be archived instead.', 'saved');
}

export async function saveShippingZoneAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const zoneId = field(form, 'zone_id') || null;
  assertManager(role, '/dashboard/shipping');
  if (zoneId && !isUuid(zoneId)) redirectWith('/dashboard/shipping', 'Invalid shipping zone.');
  const countries = field(form, 'countries').split(',').map((country) => country.trim().toUpperCase()).filter(Boolean);
  let postalRules: unknown = [];
  try { postalRules = field(form, 'postal_rules') ? JSON.parse(field(form, 'postal_rules')) : []; } catch {
    redirectWith('/dashboard/shipping', 'Postal rules must be a valid JSON array.');
  }
  const position = integer(field(form, 'position'));
  if (position === null || position < 0) redirectWith('/dashboard/shipping', 'Zone position must be a non-negative integer.');
  const { data, error } = await client.rpc('save_shipping_zone', {
    p_zone_id: zoneId,
    p_organization_id: organizationId,
    p_store_id: field(form, 'store_id'),
    p_name: field(form, 'name'),
    p_countries: countries,
    p_postal_rules: postalRules,
    p_status: field(form, 'status') || 'active',
    p_position: position,
  });
  if (error || !data) redirectWith('/dashboard/shipping', sanitizeNextError(error, 'Could not save this shipping zone.'));
  revalidateContent();
  redirectWith('/dashboard/shipping', zoneId ? 'Shipping zone updated.' : 'Shipping zone created.', 'saved');
}

export async function saveShippingZoneMethodAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const zoneId = field(form, 'zone_id');
  const methodId = field(form, 'method_id');
  assertManager(role, '/dashboard/shipping');
  if (!isUuid(zoneId) || !isUuid(methodId)) redirectWith('/dashboard/shipping', 'Select a valid zone and shipping method.');
  const { error } = await client.rpc('save_shipping_zone_method', { p_zone_id: zoneId, p_method_id: methodId, p_organization_id: organizationId });
  if (error) redirectWith('/dashboard/shipping', sanitizeNextError(error, 'Could not assign this shipping method.'));
  revalidateContent();
  redirectWith('/dashboard/shipping', 'Shipping method assigned to zone.', 'saved');
}

export async function deleteShippingZoneMethodAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const zoneId = field(form, 'zone_id');
  const methodId = field(form, 'method_id');
  assertManager(role, '/dashboard/shipping');
  if (!isUuid(zoneId) || !isUuid(methodId)) redirectWith('/dashboard/shipping', 'Invalid zone assignment.');
  const { error } = await client.rpc('delete_shipping_zone_method', { p_zone_id: zoneId, p_method_id: methodId, p_organization_id: organizationId });
  if (error) redirectWith('/dashboard/shipping', sanitizeNextError(error, 'Could not remove this zone assignment.'));
  revalidateContent();
  redirectWith('/dashboard/shipping', 'Zone assignment removed.', 'saved');
}

export async function deleteShippingZoneAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const zoneId = field(form, 'zone_id');
  assertManager(role, '/dashboard/shipping');
  if (!isUuid(zoneId)) redirectWith('/dashboard/shipping', 'Invalid shipping zone.');
  const { error } = await client.rpc('delete_shipping_zone', { p_zone_id: zoneId, p_organization_id: organizationId });
  if (error) redirectWith('/dashboard/shipping', sanitizeNextError(error, 'Could not delete this shipping zone.'));
  revalidateContent();
  redirectWith('/dashboard/shipping', 'Shipping zone deleted. Shipping methods remain available.', 'saved');
}
