-- Checkout and zone boundaries accept legacy English country names as well as
-- ISO-2 codes, but always return the canonical uppercase ISO-2 value.
create function public.commerce_normalize_country(p_country text)
returns text language plpgsql immutable set search_path = '' as $$
declare
  clean text := trim(coalesce(p_country, ''));
  normalized text;
begin
  select c.code into normalized
  from (values
      ('AD', 'Andorra'),
      ('AE', 'United Arab Emirates'),
      ('AF', 'Afghanistan'),
      ('AG', 'Antigua & Barbuda'),
      ('AI', 'Anguilla'),
      ('AL', 'Albania'),
      ('AM', 'Armenia'),
      ('AO', 'Angola'),
      ('AQ', 'Antarctica'),
      ('AR', 'Argentina'),
      ('AS', 'American Samoa'),
      ('AT', 'Austria'),
      ('AU', 'Australia'),
      ('AW', 'Aruba'),
      ('AX', 'Åland Islands'),
      ('AZ', 'Azerbaijan'),
      ('BA', 'Bosnia & Herzegovina'),
      ('BB', 'Barbados'),
      ('BD', 'Bangladesh'),
      ('BE', 'Belgium'),
      ('BF', 'Burkina Faso'),
      ('BG', 'Bulgaria'),
      ('BH', 'Bahrain'),
      ('BI', 'Burundi'),
      ('BJ', 'Benin'),
      ('BL', 'St. Barthélemy'),
      ('BM', 'Bermuda'),
      ('BN', 'Brunei'),
      ('BO', 'Bolivia'),
      ('BQ', 'Caribbean Netherlands'),
      ('BR', 'Brazil'),
      ('BS', 'Bahamas'),
      ('BT', 'Bhutan'),
      ('BV', 'Bouvet Island'),
      ('BW', 'Botswana'),
      ('BY', 'Belarus'),
      ('BZ', 'Belize'),
      ('CA', 'Canada'),
      ('CC', 'Cocos (Keeling) Islands'),
      ('CD', 'Congo - Kinshasa'),
      ('CF', 'Central African Republic'),
      ('CG', 'Congo - Brazzaville'),
      ('CH', 'Switzerland'),
      ('CI', 'Côte d’Ivoire'),
      ('CK', 'Cook Islands'),
      ('CL', 'Chile'),
      ('CM', 'Cameroon'),
      ('CN', 'China'),
      ('CO', 'Colombia'),
      ('CR', 'Costa Rica'),
      ('CU', 'Cuba'),
      ('CV', 'Cape Verde'),
      ('CW', 'Curaçao'),
      ('CX', 'Christmas Island'),
      ('CY', 'Cyprus'),
      ('CZ', 'Czechia'),
      ('DE', 'Germany'),
      ('DJ', 'Djibouti'),
      ('DK', 'Denmark'),
      ('DM', 'Dominica'),
      ('DO', 'Dominican Republic'),
      ('DZ', 'Algeria'),
      ('EC', 'Ecuador'),
      ('EE', 'Estonia'),
      ('EG', 'Egypt'),
      ('EH', 'Western Sahara'),
      ('ER', 'Eritrea'),
      ('ES', 'Spain'),
      ('ET', 'Ethiopia'),
      ('FI', 'Finland'),
      ('FJ', 'Fiji'),
      ('FK', 'Falkland Islands'),
      ('FM', 'Micronesia'),
      ('FO', 'Faroe Islands'),
      ('FR', 'France'),
      ('GA', 'Gabon'),
      ('GB', 'United Kingdom'),
      ('GD', 'Grenada'),
      ('GE', 'Georgia'),
      ('GF', 'French Guiana'),
      ('GG', 'Guernsey'),
      ('GH', 'Ghana'),
      ('GI', 'Gibraltar'),
      ('GL', 'Greenland'),
      ('GM', 'Gambia'),
      ('GN', 'Guinea'),
      ('GP', 'Guadeloupe'),
      ('GQ', 'Equatorial Guinea'),
      ('GR', 'Greece'),
      ('GS', 'South Georgia & South Sandwich Islands'),
      ('GT', 'Guatemala'),
      ('GU', 'Guam'),
      ('GW', 'Guinea-Bissau'),
      ('GY', 'Guyana'),
      ('HK', 'Hong Kong SAR China'),
      ('HM', 'Heard & McDonald Islands'),
      ('HN', 'Honduras'),
      ('HR', 'Croatia'),
      ('HT', 'Haiti'),
      ('HU', 'Hungary'),
      ('ID', 'Indonesia'),
      ('IE', 'Ireland'),
      ('IL', 'Israel'),
      ('IM', 'Isle of Man'),
      ('IN', 'India'),
      ('IO', 'British Indian Ocean Territory'),
      ('IQ', 'Iraq'),
      ('IR', 'Iran'),
      ('IS', 'Iceland'),
      ('IT', 'Italy'),
      ('JE', 'Jersey'),
      ('JM', 'Jamaica'),
      ('JO', 'Jordan'),
      ('JP', 'Japan'),
      ('KE', 'Kenya'),
      ('KG', 'Kyrgyzstan'),
      ('KH', 'Cambodia'),
      ('KI', 'Kiribati'),
      ('KM', 'Comoros'),
      ('KN', 'St. Kitts & Nevis'),
      ('KP', 'North Korea'),
      ('KR', 'South Korea'),
      ('KW', 'Kuwait'),
      ('KY', 'Cayman Islands'),
      ('KZ', 'Kazakhstan'),
      ('LA', 'Laos'),
      ('LB', 'Lebanon'),
      ('LC', 'St. Lucia'),
      ('LI', 'Liechtenstein'),
      ('LK', 'Sri Lanka'),
      ('LR', 'Liberia'),
      ('LS', 'Lesotho'),
      ('LT', 'Lithuania'),
      ('LU', 'Luxembourg'),
      ('LV', 'Latvia'),
      ('LY', 'Libya'),
      ('MA', 'Morocco'),
      ('MC', 'Monaco'),
      ('MD', 'Moldova'),
      ('ME', 'Montenegro'),
      ('MF', 'St. Martin'),
      ('MG', 'Madagascar'),
      ('MH', 'Marshall Islands'),
      ('MK', 'North Macedonia'),
      ('ML', 'Mali'),
      ('MM', 'Myanmar (Burma)'),
      ('MN', 'Mongolia'),
      ('MO', 'Macao SAR China'),
      ('MP', 'Northern Mariana Islands'),
      ('MQ', 'Martinique'),
      ('MR', 'Mauritania'),
      ('MS', 'Montserrat'),
      ('MT', 'Malta'),
      ('MU', 'Mauritius'),
      ('MV', 'Maldives'),
      ('MW', 'Malawi'),
      ('MX', 'Mexico'),
      ('MY', 'Malaysia'),
      ('MZ', 'Mozambique'),
      ('NA', 'Namibia'),
      ('NC', 'New Caledonia'),
      ('NE', 'Niger'),
      ('NF', 'Norfolk Island'),
      ('NG', 'Nigeria'),
      ('NI', 'Nicaragua'),
      ('NL', 'Netherlands'),
      ('NO', 'Norway'),
      ('NP', 'Nepal'),
      ('NR', 'Nauru'),
      ('NU', 'Niue'),
      ('NZ', 'New Zealand'),
      ('OM', 'Oman'),
      ('PA', 'Panama'),
      ('PE', 'Peru'),
      ('PF', 'French Polynesia'),
      ('PG', 'Papua New Guinea'),
      ('PH', 'Philippines'),
      ('PK', 'Pakistan'),
      ('PL', 'Poland'),
      ('PM', 'St. Pierre & Miquelon'),
      ('PN', 'Pitcairn Islands'),
      ('PR', 'Puerto Rico'),
      ('PS', 'Palestinian Territories'),
      ('PT', 'Portugal'),
      ('PW', 'Palau'),
      ('PY', 'Paraguay'),
      ('QA', 'Qatar'),
      ('RE', 'Réunion'),
      ('RO', 'Romania'),
      ('RS', 'Serbia'),
      ('RU', 'Russia'),
      ('RW', 'Rwanda'),
      ('SA', 'Saudi Arabia'),
      ('SB', 'Solomon Islands'),
      ('SC', 'Seychelles'),
      ('SD', 'Sudan'),
      ('SE', 'Sweden'),
      ('SG', 'Singapore'),
      ('SH', 'St. Helena'),
      ('SI', 'Slovenia'),
      ('SJ', 'Svalbard & Jan Mayen'),
      ('SK', 'Slovakia'),
      ('SL', 'Sierra Leone'),
      ('SM', 'San Marino'),
      ('SN', 'Senegal'),
      ('SO', 'Somalia'),
      ('SR', 'Suriname'),
      ('SS', 'South Sudan'),
      ('ST', 'São Tomé & Príncipe'),
      ('SV', 'El Salvador'),
      ('SX', 'Sint Maarten'),
      ('SY', 'Syria'),
      ('SZ', 'Eswatini'),
      ('TC', 'Turks & Caicos Islands'),
      ('TD', 'Chad'),
      ('TF', 'French Southern Territories'),
      ('TG', 'Togo'),
      ('TH', 'Thailand'),
      ('TJ', 'Tajikistan'),
      ('TK', 'Tokelau'),
      ('TL', 'Timor-Leste'),
      ('TM', 'Turkmenistan'),
      ('TN', 'Tunisia'),
      ('TO', 'Tonga'),
      ('TR', 'Türkiye'),
      ('TT', 'Trinidad & Tobago'),
      ('TV', 'Tuvalu'),
      ('TW', 'Taiwan'),
      ('TZ', 'Tanzania'),
      ('UA', 'Ukraine'),
      ('UG', 'Uganda'),
      ('UM', 'U.S. Outlying Islands'),
      ('US', 'United States'),
      ('UY', 'Uruguay'),
      ('UZ', 'Uzbekistan'),
      ('VA', 'Vatican City'),
      ('VC', 'St. Vincent & Grenadines'),
      ('VE', 'Venezuela'),
      ('VG', 'British Virgin Islands'),
      ('VI', 'U.S. Virgin Islands'),
      ('VN', 'Vietnam'),
      ('VU', 'Vanuatu'),
      ('WF', 'Wallis & Futuna'),
      ('WS', 'Samoa'),
      ('YE', 'Yemen'),
      ('YT', 'Mayotte'),
      ('ZA', 'South Africa'),
      ('ZM', 'Zambia'),
      ('ZW', 'Zimbabwe')
  ) as c(code, name)
  where c.code = upper(clean) or lower(replace(c.name, '&', 'and')) = lower(clean)
  limit 1;
  return normalized;
end;
$$;
revoke all on function public.commerce_normalize_country(text) from public, anon, authenticated, service_role;

-- Operational completion: safe product duplication/deletion and shipping zones.
-- Product deletion is blocked when immutable order lines reference the product;
-- archiving remains available for products with sales history.

create function public.duplicate_product(p_product_id uuid, p_organization_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); source public.merchant_products%rowtype; new_product_id uuid; new_id uuid;
  old_option_ids uuid[] := array[]::uuid[]; new_option_ids uuid[] := array[]::uuid[];
  old_value_ids uuid[] := array[]::uuid[]; new_value_ids uuid[] := array[]::uuid[];
  opt public.product_options%rowtype; val public.product_option_values%rowtype;
  v public.product_variants%rowtype; vov public.product_variant_option_values%rowtype;
  old_variant_id uuid; new_variant_id uuid; i integer; option_index integer; value_index integer; new_value_id uuid; new_option_id uuid;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  select * into source from public.merchant_products where id = p_product_id and organization_id = p_organization_id;
  if not found then raise exception 'Product not found'; end if;
  insert into public.merchant_products (
    organization_id, store_id, name, slug, description, sku, price_minor, compare_at_price_minor, currency,
    status, active, low_stock_threshold, track_inventory, created_by, updated_by
  ) values (
    p_organization_id, source.store_id, left(source.name, 180) || ' (Copy)',
    public.commerce_slugify(source.name || ' copy') || '-' || left(replace(gen_random_uuid()::text, '-', ''), 8),
    source.description,
    case when source.sku is null then null else left(source.sku, 40) || '-COPY-' || left(replace(gen_random_uuid()::text, '-', ''), 8) end,
    source.price_minor, source.compare_at_price_minor, source.currency, 'draft', false,
    source.low_stock_threshold, source.track_inventory, caller, caller
  ) returning id into new_product_id;

  for opt in select * from public.product_options where product_id = p_product_id and organization_id = p_organization_id order by position loop
    insert into public.product_options (organization_id, product_id, name, position)
    values (p_organization_id, new_product_id, opt.name, opt.position) returning id into new_id;
    old_option_ids := array_append(old_option_ids, opt.id); new_option_ids := array_append(new_option_ids, new_id);
    for val in select * from public.product_option_values where option_id = opt.id and organization_id = p_organization_id order by position loop
      insert into public.product_option_values (organization_id, product_id, option_id, value, position)
      values (p_organization_id, new_product_id, new_id, val.value, val.position) returning id into new_id;
      old_value_ids := array_append(old_value_ids, val.id); new_value_ids := array_append(new_value_ids, new_id);
    end loop;
  end loop;

  for v in select * from public.product_variants where product_id = p_product_id and organization_id = p_organization_id order by position loop
    old_variant_id := v.id;
    insert into public.product_variants (
      organization_id, product_id, title, sku, price_minor, compare_at_price_minor, currency, stock_quantity,
      low_stock_threshold, allow_backorder, is_default, status, position
    ) values (
      p_organization_id, new_product_id, v.title,
      case when v.sku is null then null else left(v.sku, 40) || '-COPY-' || left(replace(gen_random_uuid()::text, '-', ''), 8) end,
      v.price_minor, v.compare_at_price_minor, v.currency, 0, v.low_stock_threshold, v.allow_backorder,
      v.is_default, 'active', v.position
    ) returning id into new_variant_id;
    for vov in select * from public.product_variant_option_values where variant_id = old_variant_id and organization_id = p_organization_id loop
      option_index := 0; value_index := 0;
      for i in 1..coalesce(array_length(old_option_ids, 1), 0) loop
        if old_option_ids[i] = vov.option_id then option_index := i; end if;
      end loop;
      for i in 1..coalesce(array_length(old_value_ids, 1), 0) loop
        if old_value_ids[i] = vov.option_value_id then value_index := i; end if;
      end loop;
      if option_index > 0 and value_index > 0 then
        new_option_id := new_option_ids[option_index]; new_value_id := new_value_ids[value_index];
        insert into public.product_variant_option_values (organization_id, product_id, variant_id, option_id, option_value_id)
        values (p_organization_id, new_product_id, new_variant_id, new_option_id, new_value_id);
      end if;
    end loop;
  end loop;
  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (p_organization_id, caller, 'product.duplicated', 'product', new_product_id, jsonb_build_object('source_product_id', p_product_id));
  return new_product_id;
end;
$$;
revoke all on function public.duplicate_product(uuid, uuid) from public, anon;
grant execute on function public.duplicate_product(uuid, uuid) to authenticated;

create function public.delete_product(p_product_id uuid, p_organization_id uuid) returns text[]
language plpgsql security definer set search_path = '' as $$
declare paths text[]; product_row public.merchant_products%rowtype;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  select * into product_row from public.merchant_products where id = p_product_id and organization_id = p_organization_id for update;
  if not found then raise exception 'Product not found'; end if;
  if exists (select 1 from public.order_items where product_id = p_product_id and organization_id = p_organization_id) then
    raise exception 'This product has order history and cannot be deleted; archive it instead';
  end if;
  select array_agg(storage_path) into paths from public.product_images where product_id = p_product_id and organization_id = p_organization_id;
  delete from public.merchant_products where id = p_product_id and organization_id = p_organization_id;
  insert into public.commerce_audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (p_organization_id, auth.uid(), 'product.deleted', 'product', p_product_id, jsonb_build_object('store_id', product_row.store_id));
  return coalesce(paths, array[]::text[]);
end;
$$;
revoke all on function public.delete_product(uuid, uuid) from public, anon;
grant execute on function public.delete_product(uuid, uuid) to authenticated;

create table public.shipping_zones (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  store_id uuid not null,
  name text not null check (char_length(trim(name)) between 1 and 100),
  countries text[] not null default array[]::text[],
  postal_rules jsonb not null default '[]'::jsonb check (jsonb_typeof(postal_rules) = 'array'),
  status text not null default 'active' check (status in ('active', 'inactive')),
  position integer not null default 0 check (position >= 0),
  created_by uuid references auth.users(id) on delete set null, updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (store_id, organization_id) references public.stores(id, organization_id) on delete cascade
);
create index shipping_zones_org_store_idx on public.shipping_zones(organization_id, store_id, position);
alter table public.shipping_zones enable row level security;
create policy "organization members read shipping zones" on public.shipping_zones for select to authenticated
  using (public.commerce_is_org_member(organization_id));
revoke all on public.shipping_zones from public, anon, authenticated;
grant select on public.shipping_zones to authenticated;

create table public.shipping_zone_methods (
  zone_id uuid not null,
  method_id uuid not null,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  primary key (zone_id, method_id),
  foreign key (zone_id, organization_id) references public.shipping_zones(id, organization_id) on delete cascade,
  foreign key (method_id, organization_id) references public.shipping_methods(id, organization_id) on delete cascade
);
create index shipping_zone_methods_org_idx on public.shipping_zone_methods(organization_id, method_id);
alter table public.shipping_zone_methods enable row level security;
create policy "organization members read shipping zone methods" on public.shipping_zone_methods for select to authenticated
  using (public.commerce_is_org_member(organization_id));
revoke all on public.shipping_zone_methods from public, anon, authenticated;
grant select on public.shipping_zone_methods to authenticated;

create function public.shipping_postal_rules_are_valid(p_rules jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare rule jsonb;
begin
  if p_rules is null or jsonb_typeof(p_rules) <> 'array' or jsonb_array_length(p_rules) > 100 then return false; end if;
  for rule in select value from jsonb_array_elements(p_rules) loop
    if jsonb_typeof(rule) <> 'object' or (rule ->> 'match') not in ('exact', 'prefix')
      or char_length(coalesce(rule ->> 'postal_code', '')) not between 1 and 30 then return false; end if;
  end loop;
  return true;
end;
$$;
revoke all on function public.shipping_postal_rules_are_valid(jsonb) from public, anon, authenticated;

create function public.save_shipping_zone(
  p_zone_id uuid, p_organization_id uuid, p_store_id uuid, p_name text, p_countries text[],
  p_postal_rules jsonb, p_status text, p_position integer
) returns uuid language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); saved_id uuid; country text; clean_countries text[] := array[]::text[];
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  if char_length(trim(coalesce(p_name, ''))) not between 1 and 100 or p_status not in ('active', 'inactive')
    or coalesce(p_position, 0) < 0 or not public.shipping_postal_rules_are_valid(coalesce(p_postal_rules, '[]'::jsonb))
    or coalesce(array_length(p_countries, 1), 0) not between 1 and 250 then raise exception 'Invalid shipping zone'; end if;
  if not exists (select 1 from public.stores s where s.id = p_store_id and s.organization_id = p_organization_id) then raise exception 'Store not found'; end if;
  foreach country in array p_countries loop
    country := public.commerce_normalize_country(country);
    if country is null or country = any(clean_countries) then raise exception 'Zone countries must be unique ISO-2 codes or legacy country names'; end if;
    clean_countries := array_append(clean_countries, country);
  end loop;
  if p_zone_id is null then
    insert into public.shipping_zones (organization_id, store_id, name, countries, postal_rules, status, position, created_by, updated_by)
    values (p_organization_id, p_store_id, trim(p_name), clean_countries, coalesce(p_postal_rules, '[]'::jsonb), p_status, coalesce(p_position, 0), caller, caller)
    returning id into saved_id;
  else
    update public.shipping_zones set store_id = p_store_id, name = trim(p_name), countries = clean_countries,
      postal_rules = coalesce(p_postal_rules, '[]'::jsonb), status = p_status, position = coalesce(p_position, 0), updated_by = caller, updated_at = now()
    where id = p_zone_id and organization_id = p_organization_id returning id into saved_id;
    if saved_id is null then raise exception 'Shipping zone not found'; end if;
  end if;
  return saved_id;
end;
$$;
revoke all on function public.save_shipping_zone(uuid, uuid, uuid, text, text[], jsonb, text, integer) from public, anon;
grant execute on function public.save_shipping_zone(uuid, uuid, uuid, text, text[], jsonb, text, integer) to authenticated;

create function public.save_shipping_zone_method(p_zone_id uuid, p_method_id uuid, p_organization_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare zone public.shipping_zones%rowtype;
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  select * into zone from public.shipping_zones where id = p_zone_id and organization_id = p_organization_id;
  if not found then raise exception 'Shipping zone not found'; end if;
  if not exists (select 1 from public.shipping_methods m where m.id = p_method_id and m.organization_id = p_organization_id and m.store_id = zone.store_id) then
    raise exception 'Shipping method must belong to the zone store';
  end if;
  insert into public.shipping_zone_methods (zone_id, method_id, organization_id) values (p_zone_id, p_method_id, p_organization_id)
  on conflict (zone_id, method_id) do nothing;
end;
$$;
revoke all on function public.save_shipping_zone_method(uuid, uuid, uuid) from public, anon;
grant execute on function public.save_shipping_zone_method(uuid, uuid, uuid) to authenticated;

create function public.delete_shipping_zone_method(p_zone_id uuid, p_method_id uuid, p_organization_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  delete from public.shipping_zone_methods where zone_id = p_zone_id and method_id = p_method_id and organization_id = p_organization_id;
end;
$$;
revoke all on function public.delete_shipping_zone_method(uuid, uuid, uuid) from public, anon;
grant execute on function public.delete_shipping_zone_method(uuid, uuid, uuid) to authenticated;

create function public.delete_shipping_zone(p_zone_id uuid, p_organization_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.commerce_assert_org_manager(p_organization_id);
  delete from public.shipping_zones where id = p_zone_id and organization_id = p_organization_id;
  if not found then raise exception 'Shipping zone not found'; end if;
end;
$$;
revoke all on function public.delete_shipping_zone(uuid, uuid) from public, anon;
grant execute on function public.delete_shipping_zone(uuid, uuid) to authenticated;

-- When zones exist, checkout must match the destination country/postal rule and
-- an explicitly assigned method. Stores without zones retain legacy flat rates.
create function public.shipping_zone_allows_checkout(p_store_slug text, p_method_code text, p_address jsonb)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare s public.stores%rowtype; country text; postal text; zone public.shipping_zones%rowtype; rule jsonb;
begin
  select * into s from public.stores where slug = p_store_slug and status = 'published';
  if not found then return false; end if;
  if not exists (select 1 from public.shipping_zones z where z.store_id = s.id and z.organization_id = s.organization_id and z.status = 'active') then return true; end if;
  country := public.commerce_normalize_country(coalesce(p_address ->> 'country', ''));
  postal := trim(coalesce(p_address ->> 'postal_code', ''));
  if country is null then return false; end if;
  for zone in select * from public.shipping_zones where store_id = s.id and organization_id = s.organization_id and status = 'active' order by position loop
    if country = any(zone.countries) then
      if jsonb_array_length(zone.postal_rules) = 0 then
        if exists (select 1 from public.shipping_zone_methods zm join public.shipping_methods m on m.id = zm.method_id
          where zm.zone_id = zone.id and m.code = p_method_code and m.active) then return true; end if;
      else
        for rule in select value from jsonb_array_elements(zone.postal_rules) loop
          if (rule ->> 'match' = 'exact' and postal = rule ->> 'postal_code')
            or (rule ->> 'match' = 'prefix' and postal like (rule ->> 'postal_code') || '%') then
            if exists (select 1 from public.shipping_zone_methods zm join public.shipping_methods m on m.id = zm.method_id
              where zm.zone_id = zone.id and m.code = p_method_code and m.active) then return true; end if;
          end if;
        end loop;
      end if;
    end if;
  end loop;
  return false;
end;
$$;
revoke all on function public.shipping_zone_allows_checkout(text, text, jsonb) from public, anon, authenticated;

-- Apply the zone rule in the new checkout wrapper without changing the original
-- Phase 4 function signature or its existing callers.
create or replace function public.create_checkout_session_with_promotion(
  p_store_slug text, p_items jsonb, p_buyer_email text, p_buyer_name text, p_shipping_address jsonb,
  p_shipping_method_code text, p_provider_code text, p_idempotency_key text, p_wallet_code text default null,
  p_flow_type text default null, p_customer_country text default null, p_promotion_code text default ''
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare result jsonb; applied jsonb; token text;
begin
  if not public.shipping_zone_allows_checkout(p_store_slug, p_shipping_method_code, coalesce(p_shipping_address, '{}'::jsonb)) then
    raise exception 'The selected shipping method is not available for this delivery address';
  end if;
  result := public.create_checkout_session_with_wallet(p_store_slug, p_items, p_buyer_email, p_buyer_name,
    p_shipping_address, p_shipping_method_code, p_provider_code, p_idempotency_key, p_wallet_code, p_flow_type, p_customer_country);
  token := result ->> 'checkout_token';
  if token is not null then
    applied := public.apply_promotion_to_checkout(token, coalesce(p_promotion_code, ''));
    result := result || applied;
  end if;
  return result;
end;
$$;
revoke all on function public.create_checkout_session_with_promotion(text, jsonb, text, text, jsonb, text, text, text, text, text, text, text) from public, authenticated;
grant execute on function public.create_checkout_session_with_promotion(text, jsonb, text, text, jsonb, text, text, text, text, text, text, text) to anon, authenticated;
