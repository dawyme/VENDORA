'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { supabase } from '@/lib/supabase/server';
import { isMissingPlatformRpc, type PlatformRole } from '@/lib/platform-admin';

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();
function fail(path: string, message: string): never { redirect(`${path}?message=${encodeURIComponent(message)}`); }
async function adminActionContext() {
  const client = await supabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user || !user.email_confirmed_at) redirect('/login');
  const { data: active, error: activeError } = await client.rpc('platform_user_is_active');
  if (activeError) redirect(`/platform-console-unavailable?reason=${isMissingPlatformRpc(activeError) ? 'database-functions' : 'verification'}`);
  if (active !== true) redirect('/access-suspended');
  const { data: role, error } = await client.rpc('platform_my_role');
  if (error) redirect(`/platform-console-unavailable?reason=${isMissingPlatformRpc(error) ? 'database-functions' : 'verification'}`);
  if (role !== 'SUPER_ADMIN' && role !== 'PLATFORM_ADMIN') redirect('/dashboard');
  return { client, user, role: role as PlatformRole };
}

export async function setOrganizationStatus(form: FormData) {
  const { client, role } = await adminActionContext();
  const path = `/admin/tenants/${text(form, 'organization_id')}`;
  if (role !== 'SUPER_ADMIN') fail(path, 'Only a SUPER_ADMIN can change tenant status.');
  const organizationId = text(form, 'organization_id');
  const status = text(form, 'status');
  const reason = text(form, 'reason');
  if (!organizationId || !['active', 'suspended'].includes(status) || reason.length < 5 || reason.length > 500) fail(path, 'Provide a valid status and a reason of 5–500 characters.');
  const { error } = await client.rpc('platform_set_organization_status', { p_organization_id: organizationId, p_status: status, p_reason: reason });
  if (error) fail(path, 'Tenant status was not changed. Confirm the organization and your access, then try again.');
  revalidatePath('/admin'); revalidatePath('/admin/tenants'); revalidatePath(path); revalidatePath('/dashboard');
}

export async function setPlatformUserStatus(form: FormData) {
  const { client, role } = await adminActionContext();
  const userId = text(form, 'user_id'); const path = '/admin/users';
  if (role !== 'SUPER_ADMIN') fail(path, 'Only a SUPER_ADMIN can change user access.');
  const status = text(form, 'status'); const reason = text(form, 'reason');
  if (!userId || !['active', 'suspended'].includes(status) || reason.length < 5 || reason.length > 500) fail(path, 'Provide a valid status and reason.');
  const { error } = await client.rpc('platform_set_user_status', { p_user_id: userId, p_status: status, p_reason: reason });
  if (error) fail(path, 'User access was not changed. You cannot suspend your own or a SUPER_ADMIN account.');
  revalidatePath('/admin'); revalidatePath(path); revalidatePath('/admin/access'); revalidatePath('/dashboard');
}

export async function setPlatformAdminAccess(form: FormData) {
  const { client, role } = await adminActionContext();
  const path = '/admin/access'; const userId = text(form, 'user_id'); const requestedRole = text(form, 'role') || null;
  if (role !== 'SUPER_ADMIN') fail(path, 'Only a SUPER_ADMIN can manage platform administrator roles.');
  if (!userId || (requestedRole && !['SUPER_ADMIN', 'PLATFORM_ADMIN'].includes(requestedRole))) fail(path, 'Select a verified account and valid platform role.');
  const { error } = await client.rpc('platform_set_admin_access', { p_user_id: userId, p_role: requestedRole });
  if (error) fail(path, 'Platform access was not changed. The last SUPER_ADMIN cannot be removed or demoted.');
  revalidatePath('/admin/access'); revalidatePath('/admin/users'); revalidatePath('/admin');
}

export async function setDomainBlocked(form: FormData) {
  const { client, role } = await adminActionContext();
  const path = '/admin/domains';
  if (role !== 'SUPER_ADMIN') fail(path, 'Only a SUPER_ADMIN can restrict domain requests.');
  const domainId = text(form, 'domain_id'); const blocked = text(form, 'blocked') === 'true'; const reason = text(form, 'reason');
  if (!domainId || reason.length < 5 || reason.length > 500) fail(path, 'Provide a valid domain and audit reason.');
  const { error } = await client.rpc('platform_set_domain_block', { p_domain_id: domainId, p_blocked: blocked, p_reason: reason });
  if (error) fail(path, 'Domain request status was not changed.');
  revalidatePath(path); revalidatePath('/dashboard/domains'); revalidatePath('/admin/audit');
}

export async function savePlatformFeatureFlag(form: FormData) {
  const { client, role } = await adminActionContext();
  const path = '/admin/features';
  if (role !== 'SUPER_ADMIN') fail(path, 'Only a SUPER_ADMIN can maintain platform feature definitions.');
  const key = text(form, 'feature_key').toLowerCase(); const name = text(form, 'name');
  const description = text(form, 'description'); const enabled = text(form, 'enabled') === 'true'; const reason = text(form, 'reason');
  if (!/^[a-z][a-z0-9_.-]{1,79}$/.test(key) || name.length < 2 || name.length > 100 || description.length > 500 || reason.length < 5 || reason.length > 500) fail(path, 'Check the feature key, name, description and audit reason.');
  const { error } = await client.rpc('platform_save_feature_flag', { p_key: key, p_name: name, p_description: description, p_enabled: enabled, p_reason: reason });
  if (error) fail(path, 'Feature flag was not saved. Check the key and values.');
  revalidatePath(path); revalidatePath('/admin/tenants'); revalidatePath('/admin/audit');
}

export async function setOrganizationFeatureOverride(form: FormData) {
  const { client, role } = await adminActionContext();
  const organizationId = text(form, 'organization_id'); const featureKey = text(form, 'feature_key'); const value = text(form, 'override'); const reason = text(form, 'reason');
  const path = `/admin/tenants/${organizationId}`;
  if (role !== 'SUPER_ADMIN') fail(path, 'Only a SUPER_ADMIN can set organization feature overrides.');
  if (!organizationId || !featureKey || !['inherit','true','false'].includes(value) || reason.length < 5 || reason.length > 500) fail(path, 'Provide a valid feature override and audit reason.');
  const { error } = await client.rpc('platform_set_organization_feature', { p_organization_id: organizationId, p_key: featureKey, p_enabled: value === 'inherit' ? null : value === 'true', p_reason: reason });
  if (error) fail(path, 'Organization feature override was not saved.');
  revalidatePath(path); revalidatePath('/admin/features'); revalidatePath('/admin/audit');
}

export async function savePlatformPlan(form: FormData) {
  const { client, role } = await adminActionContext();
  const path = '/admin/plans';
  if (role !== 'SUPER_ADMIN') fail(path, 'Only a SUPER_ADMIN can configure plans.');
  const planId = text(form, 'plan_id') || null; const code = text(form, 'code').toLowerCase();
  const name = text(form, 'name'); const description = text(form, 'description'); const currency = text(form, 'currency').toUpperCase();
  const monthly = Number(text(form, 'monthly_price')); const annual = Number(text(form, 'annual_price'));
  const monthlyLabel = text(form, 'monthly_price_label'); const annualLabel = text(form, 'annual_price_label');
  const quoteOnly = text(form, 'quote_only') === 'true'; const limitsConfigurable = text(form, 'limits_configurable') === 'true';
  let entitlements: unknown;
  try { entitlements = JSON.parse(text(form, 'entitlements') || '{}'); } catch { fail(path, 'Entitlements must be valid JSON.'); }
  if (!entitlements || typeof entitlements !== 'object' || Array.isArray(entitlements) || JSON.stringify(entitlements).length > 5000) fail(path, 'Entitlements must be a JSON object under 5 KB.');
  if (!/^[a-z][a-z0-9_-]{1,47}$/.test(code) || name.length < 2 || name.length > 80 || description.length > 500 || currency !== 'USD' || !Number.isFinite(monthly) || !Number.isFinite(annual) || monthly < 0 || annual < 0 || monthly > 10000000 || annual > 10000000 || Math.round(annual * 100) !== Math.round(monthly * 100) * 10 || monthlyLabel.length < 1 || annualLabel.length < 1 || monthlyLabel.length > 40 || annualLabel.length > 40 || (quoteOnly && (!monthlyLabel.toLowerCase().startsWith('from ') || !annualLabel.toLowerCase().startsWith('from ')))) fail(path, 'Check USD prices, labels, annual price (10 monthly payments), and quote terms.');
  const { error } = await client.rpc('platform_save_plan_v2', {
    p_plan_id: planId, p_code: code, p_name: name, p_description: description, p_currency: currency,
    p_monthly_price_minor: Math.round(monthly * 100), p_annual_price_minor: Math.round(annual * 100),
    p_monthly_price_label: monthlyLabel, p_annual_price_label: annualLabel, p_quote_only: quoteOnly,
    p_limits_configurable: limitsConfigurable, p_entitlements: entitlements, p_active: text(form, 'active') === 'true',
  });
  if (error) fail(path, 'The plan was not saved. Check that its code is unique and the values are valid.');
  revalidatePath(path); revalidatePath('/admin'); revalidatePath('/dashboard'); revalidatePath('/dashboard/stores'); revalidatePath('/dashboard/plan');
}

export async function assignOrganizationPlan(form: FormData) {
  const { client, role } = await adminActionContext();
  const path = '/admin/plans';
  if (role !== 'SUPER_ADMIN') fail(path, 'Only a SUPER_ADMIN can assign organization plans.');
  const organizationId = text(form, 'organization_id');
  const planId = text(form, 'plan_id');
  const assignmentType = text(form, 'assignment_type');
  const reason = text(form, 'reason');
  const expiryInput = text(form, 'entitlement_expires_at');
  if (!organizationId || !planId || !['standard','promotion','trial'].includes(assignmentType)) fail(path, 'Select an organization, active plan and assignment type.');
  if (assignmentType !== 'standard' && (reason.length < 5 || reason.length > 500)) fail(path, 'Promotions and trials require an audit reason of 5–500 characters.');
  if (assignmentType === 'trial' && !expiryInput) fail(path, 'A trial end date is required.');
  const expiry = expiryInput ? new Date(expiryInput) : null;
  if (expiryInput && (!expiry || !Number.isFinite(expiry.getTime()) || expiry.getTime() <= Date.now())) fail(path, 'The entitlement end date must be in the future.');
  if (assignmentType === 'standard' && expiry) fail(path, 'Standard plan assignments cannot expire.');
  const { error } = await client.rpc('platform_assign_organization_plan', {
    p_organization_id: organizationId, p_plan_id: planId, p_assignment_type: assignmentType,
    p_reason: reason || null, p_entitlement_expires_at: expiry?.toISOString() ?? null,
  });
  if (error) fail(path, 'Plan was not assigned. A paid plan requires an explicit promotional/trial assignment until billing exists.');
  revalidatePath(path); revalidatePath('/admin/audit'); revalidatePath('/dashboard'); revalidatePath('/dashboard/plan');
}

export async function saveSubscriptionProviderPlan(form: FormData) {
  const { client, role } = await adminActionContext();
  const path = '/admin/subscriptions';
  if (role !== 'SUPER_ADMIN') fail(path, 'Only a SUPER_ADMIN can configure recurring provider plans.');
  const provider = text(form, 'provider_code'); const plan = text(form, 'plan_code'); const period = text(form, 'billing_period');
  const externalPlanId = text(form, 'external_plan_id'); const active = text(form, 'active') === 'true';
  if (!provider || !plan || !['month','year'].includes(period) || externalPlanId.length < 1 || externalPlanId.length > 255) fail(path, 'Provide a provider plan ID, VENDORA plan, and billing period.');
  const { error } = await client.rpc('platform_set_subscription_provider_plan', {
    p_provider_code: provider, p_plan_code: plan, p_period: period, p_external_plan_id: externalPlanId, p_active: active,
  });
  if (error) {
    const reasons: Array<[string, string]> = [
      ['Provider recurring capability is not approved', 'That provider is not approved for recurring billing yet, so it cannot be mapped to a plan.'],
      ['Active paid plan not found', 'Only active, paid, non-quote plans (Business and Professional) can be mapped.'],
      ['Invalid provider plan mapping', 'Enter a valid provider plan ID (1 to 255 characters) and billing period.'],
      ['Super administrator access required', 'Only a SUPER_ADMIN can configure provider plan mappings.'],
    ];
    const known = reasons.find(([match]) => error.message?.includes(match));
    fail(path, known ? known[1] : 'Provider plan mapping was not saved. Check the plan ID and try again.');
  }
  revalidatePath(path); revalidatePath('/admin/plans'); revalidatePath('/pricing');
}

export async function setSubscriptionProviderStatus(form: FormData) {
  const { client, role } = await adminActionContext();
  const path = '/admin/subscriptions';
  if (role !== 'SUPER_ADMIN') fail(path, 'Only a SUPER_ADMIN can change recurring provider readiness.');
  const provider = text(form, 'provider_code'); const status = text(form, 'status'); const reason = text(form, 'reason');
  if (!provider || !['sandbox_tested','awaiting_credentials','awaiting_provider_approval','partnership_required','under_development','unsupported'].includes(status) || reason.length < 5 || reason.length > 500) fail(path, 'Select a supported non-live status and provide a 5–500 character audit reason.');
  const { error } = await client.rpc('platform_set_subscription_provider_status', { p_provider_code: provider, p_status: status, p_reason: reason });
  if (error) fail(path, 'Provider readiness was not changed. Live billing is disabled.');
  revalidatePath(path); revalidatePath('/admin/plans'); revalidatePath('/dashboard/plan');
}

export async function setSubscriptionGracePeriod(form: FormData) {
  const { client, role } = await adminActionContext();
  const path = '/admin/subscriptions';
  if (role !== 'SUPER_ADMIN') fail(path, 'Only a SUPER_ADMIN can change the failed-payment grace period.');
  const days = Number(text(form, 'grace_period_days')); const reason = text(form, 'reason');
  if (!Number.isInteger(days) || days < 0 || days > 60 || reason.length < 5 || reason.length > 500) fail(path, 'Choose 0–60 grace days and provide an audit reason.');
  const { error } = await client.rpc('platform_set_billing_grace_period', { p_days: days, p_reason: reason });
  if (error) fail(path, 'Grace period was not changed.');
  revalidatePath(path); revalidatePath('/admin/plans');
}

export async function issueEnterpriseQuote(form: FormData) {
  const { client, role } = await adminActionContext();
  const path = '/admin/subscriptions';
  if (role !== 'SUPER_ADMIN') fail(path, 'Only a SUPER_ADMIN can issue Enterprise quotes.');
  const requestId = text(form, 'request_id'); const period = text(form, 'period');
  const terms = text(form, 'terms'); const reference = text(form, 'reference');
  const dollars = Number(text(form, 'amount_usd'));
  const amountMinor = Math.round(dollars * 100);
  if (!/^[0-9a-f-]{36}$/i.test(requestId) || !['month', 'year'].includes(period) || !Number.isFinite(dollars) || !Number.isSafeInteger(amountMinor) || amountMinor <= 0
    || terms.length < 5 || terms.length > 2000 || reference.length < 3 || reference.length > 120) fail(path, 'Provide a valid amount, period, terms and quote reference.');
  const { error } = await client.rpc('platform_set_enterprise_quote', { p_request_id: requestId, p_amount_minor: amountMinor, p_period: period, p_terms: terms, p_reference: reference });
  if (error) fail(path, 'The quote was not saved. The request may have been answered already, or the reference is not unique.');
  revalidatePath(path); revalidatePath('/dashboard/plan');
  fail(path, 'Enterprise quote sent to the merchant.');
}
