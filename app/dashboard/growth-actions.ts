'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireMerchant } from '@/lib/merchant';
import { supabase } from '@/lib/supabase/server';
import { isUuid, parsePercentageToBasisPoints, parsePriceToMinor, sanitizeNextError } from '@/lib/commerce/format';

function field(form: FormData, key: string): string { return String(form.get(key) ?? '').trim(); }
function redirectWith(path: string, message: string, kind: 'message' | 'saved' = 'message'): never {
  const separator = path.includes('?') ? '&' : '?';
  redirect(`${path}${separator}${kind}=${encodeURIComponent(message)}`);
}
function assertManager(role: string, backPath: string) {
  if (role !== 'owner' && role !== 'admin') redirectWith(backPath, 'Only a workspace owner or admin can perform this action.');
}
function integer(value: string, fallback: number | null = null): number | null {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : null;
}
function dateValue(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
function revalidateGrowth() {
  for (const path of ['/dashboard', '/dashboard/promotions', '/dashboard/marketing', '/dashboard/analytics', '/dashboard/orders', '/dashboard/finance']) revalidatePath(path);
}
function list(value: string): string[] { return value.split(',').map((entry) => entry.trim()).filter(Boolean); }

export async function savePromotionAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const promotionId = field(form, 'promotion_id') || null;
  const backPath = '/dashboard/promotions';
  assertManager(role, backPath);
  if (promotionId && !isUuid(promotionId)) redirectWith(backPath, 'Invalid promotion identifier.');
  const automatic = form.getAll('automatic').includes('true');
  const kind = field(form, 'kind');
  const percentage = kind === 'percentage'
    ? parsePercentageToBasisPoints(field(form, 'value_percentage'))
    : { ok: true as const, value: null };
  const fixed = parsePriceToMinor(field(form, 'amount') || '', { allowEmpty: true });
  if (!percentage.ok) redirectWith(backPath, percentage.error);
  if (!fixed.ok) redirectWith(backPath, fixed.error);
  const startsAt = dateValue(field(form, 'starts_at'));
  const endsAt = dateValue(field(form, 'ends_at'));
  if (!startsAt || !endsAt) redirectWith(backPath, 'Enter valid promotion start and end dates.');
  const usageLimit = integer(field(form, 'usage_limit'));
  const perCustomerLimit = integer(field(form, 'per_customer_limit'));
  if ((field(form, 'usage_limit') && usageLimit === null) || (field(form, 'per_customer_limit') && perCustomerLimit === null)) redirectWith(backPath, 'Usage limits must be whole numbers.');
  const eligibility: Record<string, unknown> = {};
  const countries = list(field(form, 'customer_countries').toUpperCase());
  const domains = list(field(form, 'customer_email_domains').toLowerCase());
  const productIds = list(field(form, 'product_ids'));
  if (countries.length) eligibility.customer_countries = countries;
  if (domains.length) eligibility.customer_email_domains = domains;
  if (productIds.length) eligibility.product_ids = productIds;
  const minimum = parsePriceToMinor(field(form, 'min_subtotal') || '', { allowEmpty: true });
  if (!minimum.ok) redirectWith(backPath, minimum.error);
  if (minimum.value !== null) eligibility.min_subtotal_minor = minimum.value;
  if (form.getAll('first_order').includes('true')) eligibility.first_order = true;
  const { data, error } = await client.rpc('save_promotion', {
    p_promotion_id: promotionId,
    p_organization_id: organizationId,
    p_store_id: field(form, 'store_id'),
    p_code: automatic ? '' : field(form, 'code').toUpperCase(),
    p_name: field(form, 'name'),
    p_automatic: automatic,
    p_kind: kind,
    p_value_bps: kind === 'percentage' ? percentage.value : null,
    p_amount_minor: kind === 'fixed' ? fixed.value : null,
    p_currency: field(form, 'currency').toUpperCase() || 'USD',
    p_starts_at: startsAt,
    p_ends_at: endsAt,
    p_usage_limit: usageLimit,
    p_per_customer_limit: perCustomerLimit,
    p_status: field(form, 'status') || 'draft',
    p_eligibility: eligibility,
  });
  if (error || !data) redirectWith(backPath, sanitizeNextError(error, 'Could not save this promotion.'));
  revalidateGrowth();
  redirectWith(backPath, promotionId ? 'Promotion updated.' : automatic ? 'Automatic promotion created.' : 'Discount code created.', 'saved');
}

export async function setPromotionStatusAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const promotionId = field(form, 'promotion_id');
  const status = field(form, 'status');
  assertManager(role, '/dashboard/promotions');
  if (!isUuid(promotionId) || !['draft', 'active', 'paused', 'expired'].includes(status)) redirectWith('/dashboard/promotions', 'Invalid promotion status request.');
  const { error } = await client.rpc('set_promotion_status', { p_promotion_id: promotionId, p_organization_id: organizationId, p_status: status });
  if (error) redirectWith('/dashboard/promotions', sanitizeNextError(error, 'Could not update this promotion.'));
  revalidateGrowth();
  redirectWith('/dashboard/promotions', `Promotion moved to ${status}.`, 'saved');
}

export async function deletePromotionAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const promotionId = field(form, 'promotion_id');
  assertManager(role, '/dashboard/promotions');
  if (!isUuid(promotionId)) redirectWith('/dashboard/promotions', 'Invalid promotion identifier.');
  const { error } = await client.rpc('delete_promotion', { p_promotion_id: promotionId, p_organization_id: organizationId });
  if (error) redirectWith('/dashboard/promotions', sanitizeNextError(error, 'Could not delete this promotion. Its redemption history must be retained.'));
  revalidateGrowth();
  redirectWith('/dashboard/promotions', 'Promotion deleted.', 'saved');
}

export async function saveCampaignAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const campaignId = field(form, 'campaign_id') || null;
  const backPath = '/dashboard/marketing';
  assertManager(role, backPath);
  if (campaignId && !isUuid(campaignId)) redirectWith(backPath, 'Invalid campaign identifier.');
  const startsAt = dateValue(field(form, 'starts_at'));
  const endsAt = dateValue(field(form, 'ends_at'));
  if (!startsAt || !endsAt) redirectWith(backPath, 'Enter valid campaign start and end dates.');
  let audience: unknown = {};
  try { audience = field(form, 'audience') ? JSON.parse(field(form, 'audience')) : {}; } catch { redirectWith(backPath, 'Audience rules must be a valid JSON object.'); }
  const promotionId = field(form, 'promotion_id') || null;
  if (promotionId && !isUuid(promotionId)) redirectWith(backPath, 'Select a valid promotion.');
  const { data, error } = await client.rpc('save_marketing_campaign', {
    p_campaign_id: campaignId,
    p_organization_id: organizationId,
    p_store_id: field(form, 'store_id'),
    p_name: field(form, 'name'),
    p_channel: field(form, 'channel'),
    p_status: field(form, 'status') || 'draft',
    p_starts_at: startsAt,
    p_ends_at: endsAt,
    p_audience: audience,
    p_promotion_id: promotionId,
    p_notes: String(form.get('notes') ?? ''),
  });
  if (error || !data) redirectWith(backPath, sanitizeNextError(error, 'Could not save this campaign.'));
  revalidateGrowth();
  redirectWith(backPath, campaignId ? 'Campaign updated.' : 'Campaign created.', 'saved');
}

export async function setCampaignStatusAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const campaignId = field(form, 'campaign_id');
  const status = field(form, 'status');
  assertManager(role, '/dashboard/marketing');
  if (!isUuid(campaignId) || !['draft', 'scheduled', 'active', 'paused', 'completed'].includes(status)) redirectWith('/dashboard/marketing', 'Invalid campaign status request.');
  const { error } = await client.rpc('set_marketing_campaign_status', { p_campaign_id: campaignId, p_organization_id: organizationId, p_status: status });
  if (error) redirectWith('/dashboard/marketing', sanitizeNextError(error, 'Could not update this campaign.'));
  revalidateGrowth();
  redirectWith('/dashboard/marketing', `Campaign moved to ${status}.`, 'saved');
}

export async function deleteCampaignAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  const campaignId = field(form, 'campaign_id');
  assertManager(role, '/dashboard/marketing');
  if (!isUuid(campaignId)) redirectWith('/dashboard/marketing', 'Invalid campaign identifier.');
  const { error } = await client.rpc('delete_marketing_campaign', { p_campaign_id: campaignId, p_organization_id: organizationId });
  if (error) redirectWith('/dashboard/marketing', sanitizeNextError(error, 'Could not delete this campaign.'));
  revalidateGrowth();
  redirectWith('/dashboard/marketing', 'Campaign deleted.', 'saved');
}

function safeCheckoutPromotionError(message: string | undefined): string {
  const known = ['Promotion code is not valid for this store', 'This promotion is not currently active', 'This promotion has reached its usage limit', 'This promotion has reached its per-customer limit', 'This promotion is not eligible for the checkout details', 'A promotion must leave a positive checkout total', 'A payment attempt has already started; discounts cannot be changed', 'This checkout is no longer available for discounts'];
  return known.find((snippet) => message?.includes(snippet)) ?? 'We could not apply that promotion. Check the code and checkout details, then try again.';
}

/** Buyer-facing discount application. The raw token is required; no merchant session is needed. */
export async function applyCheckoutPromotionAction(form: FormData) {
  const token = field(form, 'checkout_token');
  const code = field(form, 'promotion_code').toUpperCase();
  const path = `/checkout/${encodeURIComponent(token)}`;
  if (!/^[0-9a-f]{64}$/.test(token)) redirect('/checkout?message=Invalid+checkout+session');
  const client = await supabase({ readOnly: true });
  const { data, error } = await client.rpc('apply_promotion_to_checkout', { p_public_token: token, p_promotion_code: code });
  if (error) redirectWith(path, safeCheckoutPromotionError(error.message));
  const result = data as { promotion_applied?: boolean; discount_minor?: number; promotion_code?: string | null; promotion_name?: string } | null;
  if (!result) redirectWith(path, 'We could not apply that promotion. Please try again.');
  revalidateGrowth();
  redirectWith(path, result.promotion_applied ? `${result.promotion_name ?? result.promotion_code ?? 'Promotion'} applied. Your total has been updated securely.` : 'No automatic promotion matched this checkout.', 'saved');
}
