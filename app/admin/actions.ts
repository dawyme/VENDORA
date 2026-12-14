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
  let entitlements: unknown;
  try { entitlements = JSON.parse(text(form, 'entitlements') || '{}'); } catch { fail(path, 'Entitlements must be valid JSON.'); }
  if (!entitlements || typeof entitlements !== 'object' || Array.isArray(entitlements) || JSON.stringify(entitlements).length > 5000) fail(path, 'Entitlements must be a JSON object under 5 KB.');
  if (!/^[a-z][a-z0-9_-]{1,47}$/.test(code) || name.length < 2 || name.length > 80 || description.length > 500 || !/^[A-Z]{3}$/.test(currency) || !Number.isFinite(monthly) || !Number.isFinite(annual) || monthly < 0 || annual < 0 || monthly > 10000000 || annual > 10000000) fail(path, 'Check plan name, code, currency and prices.');
  const { error } = await client.rpc('platform_save_plan', {
    p_plan_id: planId, p_code: code, p_name: name, p_description: description, p_currency: currency,
    p_monthly_price_minor: Math.round(monthly * 100), p_annual_price_minor: Math.round(annual * 100),
    p_entitlements: entitlements, p_active: text(form, 'active') === 'true',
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
