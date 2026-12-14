-- Keep the merchant_products table under RLS while allowing authenticated platform
-- administrators a read-only cross-tenant inventory view. No mutation grants/policies
-- are added, and this does not expose supplier credentials or provider metadata.
create policy "platform administrators read merchant products"
on public.merchant_products
for select to authenticated
using (
  public.platform_user_is_active()
  and public.platform_my_role() in ('SUPER_ADMIN', 'PLATFORM_ADMIN')
);

-- Explicit capability probe prevents an empty RLS-filtered result from being
-- misreported as an empty catalog when this migration is absent on a deployment.
create function public.platform_admin_product_directory_ready()
returns boolean
language sql stable security definer set search_path = '' as $$
  select public.platform_user_is_active()
    and coalesce(public.platform_my_role() in ('SUPER_ADMIN', 'PLATFORM_ADMIN'), false)
$$;
revoke all on function public.platform_admin_product_directory_ready() from public, anon;
grant execute on function public.platform_admin_product_directory_ready() to authenticated;
