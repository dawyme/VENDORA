-- Also apply the privilege fix on development projects that already ran the
-- original foundation migration. TRUNCATE is not governed by RLS.
revoke all on public.organizations, public.organization_members, public.merchant_profiles from public, anon, authenticated;
grant select on public.organizations, public.organization_members, public.merchant_profiles to authenticated;
