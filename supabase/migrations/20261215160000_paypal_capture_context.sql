-- Service-role-only lookup used by the checkout return page to capture an APPROVED PayPal order.
-- It returns identifiers only; payment state is still written exclusively by the verified webhook.
create function public.get_provider_capture_context(p_public_token_hash text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare cs public.checkout_sessions%rowtype; ps public.payment_sessions%rowtype;
begin
  if p_public_token_hash is null or p_public_token_hash !~ '^[0-9a-f]{64}$' then return null; end if;
  select * into cs from public.checkout_sessions where public_token_hash = p_public_token_hash;
  if not found then return null; end if;
  select * into ps from public.payment_sessions
   where checkout_session_id = cs.id and provider_code in ('paypal','paypal_wallet') and status in ('created','pending')
   order by created_at desc limit 1;
  if not found or ps.provider_session_id is null then return null; end if;
  return jsonb_build_object('payment_session_id',ps.id,'provider_code',ps.provider_code,'provider_session_id',ps.provider_session_id,
    'connection_id',ps.connection_id,'organization_id',ps.organization_id,'mode',ps.provider_mode,'status',ps.status);
end;
$$;
revoke all on function public.get_provider_capture_context(text) from public, anon, authenticated;
grant execute on function public.get_provider_capture_context(text) to service_role;
