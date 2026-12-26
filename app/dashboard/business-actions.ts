'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireMerchant } from '@/lib/merchant';
import { supabase } from '@/lib/supabase/server';
import { isUuid, parsePriceToMinor, sanitizeNextError } from '@/lib/commerce/format';

export type BusinessActionResult = { ok: boolean; message: string; invitationUrl?: string };

function field(form: FormData, key: string): string { return String(form.get(key) ?? '').trim(); }
function managerOnly(role: string): boolean { return role === 'owner' || role === 'admin'; }
function back(path: string, message: string, kind: 'message' | 'saved' = 'message'): never {
  const separator = path.includes('?') ? '&' : '?';
  redirect(`${path}${separator}${kind}=${encodeURIComponent(message)}`);
}
function revalidateBusiness() {
  for (const path of ['/dashboard', '/dashboard/settings', '/dashboard/team', '/dashboard/finance', '/dashboard/plan']) revalidatePath(path);
}
function failure(error: { message?: string } | null, fallback: string): BusinessActionResult {
  return { ok: false, message: sanitizeNextError(error, fallback) };
}

export async function saveOrganizationSettingsAction(form: FormData) {
  const { client, organizationId, organizationName, role } = await requireMerchant();
  if (!managerOnly(role)) back('/dashboard/settings', 'Only a workspace owner or admin can change settings.');
  const address = Object.fromEntries([
    ['line1', field(form, 'line1')], ['line2', field(form, 'line2')], ['city', field(form, 'city')],
    ['region', field(form, 'region')], ['postal_code', field(form, 'postal_code')], ['country', field(form, 'address_country').toUpperCase()],
  ].filter(([, value]) => value)) as Record<string, string>;
  const taxRate = Number(field(form, 'default_tax_rate_bps') || 0);
  if (!Number.isInteger(taxRate) || taxRate < 0 || taxRate > 10000) back('/dashboard/settings', 'Tax rate must be a whole number of basis points from 0 to 10000.');
  const { error } = await client.rpc('save_organization_settings', {
    p_organization_id: organizationId,
    p_name: field(form, 'name'),
    p_legal_name: field(form, 'legal_name'),
    p_support_email: field(form, 'support_email'),
    p_support_phone: field(form, 'support_phone'),
    p_address: address,
    p_country_code: field(form, 'country_code').toUpperCase(),
    p_currency: field(form, 'currency').toUpperCase(),
    p_timezone: field(form, 'timezone'),
    p_tax_registration_number: field(form, 'tax_registration_number'),
    p_default_tax_rate_bps: taxRate,
    p_guest_checkout: form.getAll('guest_checkout').includes('true'),
    p_order_notes_enabled: form.getAll('order_notes_enabled').includes('true'),
    p_require_phone: form.getAll('require_phone').includes('true'),
    p_terms_url: field(form, 'terms_url'),
  });
  if (error) back('/dashboard/settings', sanitizeNextError(error, 'Could not save organization settings.'));
  revalidateBusiness();
  back('/dashboard/settings', `${organizationName} settings saved.`, 'saved');
}

export async function saveExpenseAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  if (!managerOnly(role)) back('/dashboard/finance', 'Only a workspace owner or admin can manage expenses.');
  const expenseId = field(form, 'expense_id') || null;
  if (expenseId && !isUuid(expenseId)) back('/dashboard/finance', 'Invalid expense identifier.');
  const amount = parsePriceToMinor(field(form, 'amount'));
  if (!amount.ok) back('/dashboard/finance', amount.error);
  if (amount.value === null || amount.value <= 0) back('/dashboard/finance', 'Enter an expense amount greater than zero.');
  const expenseDate = field(form, 'expense_date');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expenseDate) || Number.isNaN(new Date(`${expenseDate}T00:00:00Z`).getTime())) back('/dashboard/finance', 'Enter a valid expense date.');
  const { error } = await client.rpc('save_merchant_expense', {
    p_expense_id: expenseId,
    p_organization_id: organizationId,
    p_category: field(form, 'category'),
    p_description: field(form, 'description'),
    p_amount_minor: amount.value,
    p_currency: field(form, 'currency').toUpperCase(),
    p_expense_date: expenseDate,
    p_receipt_url: field(form, 'receipt_url'),
    p_notes: String(form.get('notes') ?? ''),
  });
  if (error) back('/dashboard/finance', sanitizeNextError(error, 'Could not save this expense.'));
  revalidateBusiness();
  back('/dashboard/finance', expenseId ? 'Expense updated.' : 'Expense recorded.', 'saved');
}

export async function setExpenseStatusAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  if (!managerOnly(role)) back('/dashboard/finance', 'Only a workspace owner or admin can manage expenses.');
  const expenseId = field(form, 'expense_id');
  const status = field(form, 'status');
  if (!isUuid(expenseId) || !['pending', 'approved', 'rejected'].includes(status)) back('/dashboard/finance', 'Invalid expense status request.');
  const { error } = await client.rpc('set_merchant_expense_status', { p_expense_id: expenseId, p_organization_id: organizationId, p_status: status });
  if (error) back('/dashboard/finance', sanitizeNextError(error, 'Could not update this expense.'));
  revalidateBusiness();
  back('/dashboard/finance', `Expense marked ${status}.`, 'saved');
}

export async function deleteExpenseAction(form: FormData) {
  const { client, organizationId, role } = await requireMerchant();
  if (!managerOnly(role)) back('/dashboard/finance', 'Only a workspace owner or admin can manage expenses.');
  const expenseId = field(form, 'expense_id');
  if (!isUuid(expenseId)) back('/dashboard/finance', 'Invalid expense identifier.');
  const { error } = await client.rpc('delete_merchant_expense', { p_expense_id: expenseId, p_organization_id: organizationId });
  if (error) back('/dashboard/finance', sanitizeNextError(error, 'Only pending expenses can be deleted.'));
  revalidateBusiness();
  back('/dashboard/finance', 'Pending expense deleted.', 'saved');
}

export async function createTeamInvitationAction(form: FormData): Promise<BusinessActionResult> {
  const { client, organizationId, role } = await requireMerchant();
  if (!managerOnly(role)) return { ok: false, message: 'Only a workspace owner or admin can invite team members.' };
  const email = field(form, 'email').toLowerCase();
  const inviteRole = field(form, 'role');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 254) return { ok: false, message: 'Enter a valid email address.' };
  if (!['admin', 'staff'].includes(inviteRole)) return { ok: false, message: 'Choose admin or staff access.' };
  const days = Number(field(form, 'expires_days') || 7);
  if (!Number.isInteger(days) || days < 1 || days > 30) return { ok: false, message: 'Invitations must expire between 1 and 30 days.' };
  const { data, error } = await client.rpc('create_team_invitation', {
    p_organization_id: organizationId,
    p_email: email,
    p_role: inviteRole,
    p_expires_at: new Date(Date.now() + days * 86400000).toISOString(),
  });
  if (error || !data || typeof data !== 'object') return failure(error, 'Could not create this invitation.');
  const invitation = data as { token?: string; expires_at?: string };
  if (!invitation.token || !/^[0-9a-f]{64}$/.test(invitation.token)) return { ok: false, message: 'The invitation was created but its one-time link could not be prepared. Ask an administrator to review the team records.' };
  revalidateBusiness();
  return { ok: true, message: `Invitation created for ${email}. Share this one-time link; it will not be shown again.`, invitationUrl: `/accept-invitation?token=${invitation.token}` };
}

export async function revokeTeamInvitationAction(form: FormData): Promise<BusinessActionResult> {
  const { client, organizationId, role } = await requireMerchant();
  if (!managerOnly(role)) return { ok: false, message: 'Only a workspace owner or admin can manage invitations.' };
  const invitationId = field(form, 'invitation_id');
  if (!isUuid(invitationId)) return { ok: false, message: 'Invalid invitation identifier.' };
  const { error } = await client.rpc('revoke_team_invitation', { p_invitation_id: invitationId, p_organization_id: organizationId });
  if (error) return failure(error, 'Could not revoke this invitation.');
  revalidateBusiness();
  return { ok: true, message: 'Invitation revoked.' };
}

export async function updateTeamMemberRoleAction(form: FormData): Promise<BusinessActionResult> {
  const { client, organizationId, role } = await requireMerchant();
  if (!managerOnly(role)) return { ok: false, message: 'Only a workspace owner or admin can change roles.' };
  const userId = field(form, 'user_id');
  const nextRole = field(form, 'role');
  if (!isUuid(userId) || !['owner', 'admin', 'staff'].includes(nextRole)) return { ok: false, message: 'Invalid member or role.' };
  const { error } = await client.rpc('update_team_member_role', { p_organization_id: organizationId, p_user_id: userId, p_role: nextRole });
  if (error) return failure(error, 'Could not update this member role.');
  revalidateBusiness();
  return { ok: true, message: 'Member role updated.' };
}

export async function revokeTeamMemberAction(form: FormData): Promise<BusinessActionResult> {
  const { client, organizationId, role, user } = await requireMerchant();
  if (!managerOnly(role)) return { ok: false, message: 'Only a workspace owner or admin can remove members.' };
  const userId = field(form, 'user_id');
  if (!isUuid(userId)) return { ok: false, message: 'Invalid member identifier.' };
  if (userId === user.id) return { ok: false, message: 'You cannot remove your own access.' };
  const { error } = await client.rpc('revoke_team_member', { p_organization_id: organizationId, p_user_id: userId });
  if (error) return failure(error, 'Could not remove this member.');
  revalidateBusiness();
  return { ok: true, message: 'Member removed from this workspace.' };
}

/** Public invitation acceptance; the RPC verifies the signed-in email and expiry. */
export async function acceptTeamInvitationAction(form: FormData) {
  const token = field(form, 'token');
  if (!/^[0-9a-f]{64}$/.test(token)) redirect('/accept-invitation?message=Invalid+invitation+link');
  const client = await supabase();
  const { data, error } = await client.rpc('accept_team_invitation', { p_token: token });
  if (error) redirect(`/accept-invitation?message=${encodeURIComponent(sanitizeNextError(error, 'This invitation could not be accepted.'))}`);
  revalidateBusiness();
  redirect(`/dashboard?invitation=accepted&workspace=${encodeURIComponent(String(data ?? ''))}`);
}
