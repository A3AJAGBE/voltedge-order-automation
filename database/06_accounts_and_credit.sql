-- Customer accounts and store credit. Sign-in and passwords are handled by Supabase Auth.

-- Credit set aside on an order: RESERVED until payment is confirmed (USED) or the order is cancelled (RETURNED).
alter table public.orders
  add column credit_used_ngn bigint not null default 0,
  add column credit_status text not null default 'NONE' check (credit_status in ('NONE', 'RESERVED', 'USED', 'RETURNED')),
  add column amount_due_ngn bigint generated always as (total_ngn - credit_used_ngn) stored,
  add constraint credit_within_total check (credit_used_ngn between 0 and total_ngn);

-- The signed-in customer's email address, only if they have proved it is theirs.
create function public.account_email() returns text language sql stable security definer set search_path = '' as $$
  select lower(u.email) from auth.users u where u.id = auth.uid() and u.email_confirmed_at is not null
$$;

-- Credit earned on paid orders, less credit spent or set aside.
create function public.credit_balance(p_email text) returns bigint language sql stable set search_path = '' as $$
  select greatest(0, coalesce(sum(bonus_ngn) filter (where bonus_status = 'ACTIVE'), 0)
                   - coalesce(sum(credit_used_ngn) filter (where credit_status in ('RESERVED', 'USED')), 0))::bigint
  from public.orders where customer_email = p_email and customer_id is not null
$$;

-- Everything the account page shows. It can only ever return the signed-in customer's own details.
create function public.my_account() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_email text := public.account_email();
begin
  if v_email is null then raise exception 'Please sign in to see your account.'; end if;
  return jsonb_build_object(
    'email', v_email,
    'name', (select c.name from public.customers c where c.email = v_email),
    'phone', (select c.phone from public.customers c where c.email = v_email),
    'credit_ngn', public.credit_balance(v_email),
    'pending_credit_ngn', (select coalesce(sum(bonus_ngn), 0) from public.orders where customer_email = v_email and bonus_status = 'PENDING'),
    'orders', (select coalesce(jsonb_agg(jsonb_build_object(
        'reference', o.reference, 'created_at', o.created_at, 'total_ngn', o.total_ngn, 'credit_used_ngn', o.credit_used_ngn, 'credit_status', o.credit_status,
        'amount_due_ngn', o.amount_due_ngn, 'bonus_ngn', o.bonus_ngn, 'bonus_status', o.bonus_status, 'order_status', o.order_status, 'payment_status', o.payment_status,
        'items', (select jsonb_agg(jsonb_build_object('product', i.product_name, 'quantity', i.quantity) order by i.id) from public.order_items i where i.order_id = o.id)
      ) order by o.created_at desc), '[]'::jsonb)
      from (select * from public.orders where customer_email = v_email order by created_at desc limit 20) o));
end $$;

-- Places an order. The same rules as before, plus the choice to use store credit.
drop function public.place_order(uuid, text, text, text, jsonb);
create function public.place_order(p_request_id uuid, p_name text, p_email text, p_phone text, p_items jsonb, p_use_credit boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  c_bonus_from  constant bigint  := 500000;   -- orders of this total or more earn the bonus
  c_bonus_rate  constant numeric := 0.05;
  c_large_qty   constant integer := 5;        -- more than this of one product is checked by a person
  c_vip_spend   constant bigint  := 2000000;  -- confirmed spend that makes a customer VIP
  v_name  text := nullif(trim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), '');
  v_email text := nullif(lower(trim(coalesce(p_email, ''))), '');
  v_phone text := nullif(regexp_replace(coalesce(p_phone, ''), '[^0-9+]', '', 'g'), '');
  v_lines jsonb; v_order public.orders; v_customer public.customers;
  v_total bigint; v_due bigint; v_credit bigint := 0; v_account text; v_bonus bigint; v_spend bigint := 0; v_paid integer := 0;
  v_tags text[] := '{}'; v_reasons text[] := '{}'; v_missing text[] := '{}'; v_status text; v_ref text;
begin
  if p_request_id is null then raise exception 'The order could not be identified. Please try again.'; end if;

  -- The same checkout sent twice returns the first order.
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  select * into v_order from public.orders where request_id = p_request_id;
  if found then
    return jsonb_build_object('reference', v_order.reference, 'total_ngn', v_order.total_ngn, 'bonus_ngn', v_order.bonus_ngn, 'payment_status', v_order.payment_status,
      'credit_used_ngn', v_order.credit_used_ngn, 'amount_due_ngn', v_order.amount_due_ngn);
  end if;

  if length(v_name) > 100 or length(v_email) > 254 or length(v_phone) > 20 then
    raise exception 'One of your details is too long. Please check the form.';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 24 then
    raise exception 'Your basket is empty or too large.';
  end if;
  if exists (select 1 from jsonb_array_elements(p_items) i
             where jsonb_typeof(i) <> 'object' or coalesce(i ->> 'product_id', '') !~ '^[0-9]{1,9}$' or coalesce(i ->> 'quantity', '') !~ '^[0-9]{1,2}$' or (i ->> 'quantity') = '0' or (i ->> 'quantity') = '00') then
    raise exception 'A product or quantity in your basket is not valid.';
  end if;

  -- Store credit belongs to a verified account, and only pays for that account's own orders.
  if coalesce(p_use_credit, false) then
    v_account := public.account_email();
    if v_account is null then raise exception 'Please sign in to use your store credit.'; end if;
    if v_email is distinct from v_account then raise exception 'To use your store credit, place the order with the email address of your account.'; end if;
  end if;

  -- Limits that stop the form being used to flood the team or a stranger's inbox.
  if (select count(*) from public.orders where created_at > now() - interval '1 hour') >= 60
     or (select count(*) from public.orders where customer_email = v_email and created_at > now() - interval '1 hour') >= 6 then
    raise exception 'Too many orders in a short time. Please try again later.';
  end if;

  -- Prices come from the products table, never from the browser.
  with wanted as (
    select (i ->> 'product_id')::bigint as product_id, sum((i ->> 'quantity')::integer) as quantity
    from jsonb_array_elements(p_items) i group by 1
  )
  select jsonb_agg(jsonb_build_object('product_id', p.id, 'name', p.name, 'price', p.price_ngn, 'stock', p.stock, 'quantity', w.quantity) order by p.id),
         sum(w.quantity * p.price_ngn)
  into v_lines, v_total
  from wanted w join public.products p on p.id = w.product_id and p.active;

  if coalesce(jsonb_array_length(v_lines), 0) <> (select count(distinct i ->> 'product_id') from jsonb_array_elements(p_items) i) then
    raise exception 'A product in your basket is no longer available.';
  end if;
  if exists (select 1 from jsonb_array_elements(v_lines) l where (l ->> 'quantity')::integer > 99) then
    raise exception 'A quantity in your basket is too large.';
  end if;

  -- Missing or badly formed details
  if v_name is null then v_missing := array_append(v_missing, 'Customer name is missing'); end if;
  if v_email is null then v_missing := array_append(v_missing, 'Email address is missing');
  elsif v_email !~ '^[^@\s,;<>"]+@[^@\s,;<>"]+\.[a-z]{2,}$' then v_missing := array_append(v_missing, 'Email address is not valid'); end if;
  if v_phone is null then v_missing := array_append(v_missing, 'Phone number is missing');
  elsif v_phone !~ '^\+?[0-9]{10,15}$' then v_missing := array_append(v_missing, 'Phone number is not valid'); end if;

  -- Customer record. An existing customer's details are never overwritten from the website.
  if cardinality(v_missing) = 0 then
    insert into public.customers (email, name, phone) values (v_email, v_name, v_phone) on conflict (email) do nothing;
    select * into v_customer from public.customers where email = v_email for update;
    if right(v_customer.phone, 10) <> right(v_phone, 10) then
      v_reasons := array_append(v_reasons, 'Phone number differs from this customer''s record');
    end if;
    select count(*), coalesce(sum(amount_due_ngn), 0) into v_paid, v_spend
    from public.orders where customer_id = v_customer.id and payment_status = 'PAYMENT_CONFIRMED';
    -- The customer row is locked above, so two orders at once cannot spend the same credit.
    if coalesce(p_use_credit, false) then v_credit := least(public.credit_balance(v_email), v_total); end if;
  end if;

  -- Checks that send an order to a person
  v_reasons := v_reasons || coalesce((
    select array_agg(format('%s: %s ordered, %s in stock', l ->> 'name', l ->> 'quantity', l ->> 'stock'))
    from jsonb_array_elements(v_lines) l where (l ->> 'quantity')::integer > (l ->> 'stock')::integer), '{}');
  v_reasons := v_reasons || coalesce((
    select array_agg(format('%s: unusually large quantity (%s)', l ->> 'name', l ->> 'quantity'))
    from jsonb_array_elements(v_lines) l where (l ->> 'quantity')::integer > c_large_qty), '{}');

  select o.reference into v_ref from public.orders o
  where v_email is not null and o.customer_email = v_email and o.order_status <> 'CANCELLED'
    and o.created_at > now() - interval '10 minutes'
    and (select jsonb_object_agg(i.product_id, i.quantity) from public.order_items i where i.order_id = o.id)
      = (select jsonb_object_agg(l ->> 'product_id', (l ->> 'quantity')::integer) from jsonb_array_elements(v_lines) l)
  order by o.created_at desc limit 1;
  if v_ref is not null then
    v_reasons := array_append(v_reasons, 'Possible duplicate of ' || v_ref);
    v_tags := array_append(v_tags, 'POSSIBLE_DUPLICATE');
  end if;

  -- Classification
  v_due := v_total - v_credit;  -- the bonus is earned on what is still to pay, never on credit
  v_bonus := case when v_due >= c_bonus_from then round(v_due * c_bonus_rate) else 0 end;
  v_tags := array[case when v_total >= c_bonus_from then 'HIGH_VALUE_ORDER' else 'STANDARD_ORDER' end, 'PAYMENT_PENDING'] || v_tags;
  if v_customer.id is not null then
    v_tags := array_append(v_tags, case when v_spend >= c_vip_spend then 'VIP_CUSTOMER' when v_paid > 0 then 'RETURNING_CUSTOMER' else 'NEW_CUSTOMER' end);
  end if;
  if cardinality(v_missing) > 0 then v_tags := array_append(v_tags, 'INCOMPLETE_ORDER'); end if;
  if cardinality(v_reasons) > 0 or cardinality(v_missing) > 0 then v_tags := array_append(v_tags, 'REVIEW_REQUIRED'); end if;
  v_status := case when cardinality(v_missing) > 0 then 'INCOMPLETE' when cardinality(v_reasons) > 0 then 'UNDER_REVIEW' else 'RECEIVED' end;

  loop
    v_ref := 'VE-' || to_char(now() at time zone 'Africa/Lagos', 'YYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
    exit when not exists (select 1 from public.orders where reference = v_ref);
  end loop;

  insert into public.orders (reference, request_id, customer_id, customer_name, customer_email, customer_phone, total_ngn, bonus_ngn, bonus_status, order_status, tags, review_reasons, credit_used_ngn, credit_status)
  values (v_ref, p_request_id, v_customer.id, v_name, v_email, v_phone, v_total, v_bonus, case when v_bonus > 0 then 'PENDING' else 'NOT_ELIGIBLE' end, v_status, v_tags, v_missing || v_reasons, v_credit, case when v_credit > 0 then 'RESERVED' else 'NONE' end)
  returning * into v_order;
  insert into public.order_items (order_id, product_id, product_name, quantity, unit_price_ngn)
  select v_order.id, (l ->> 'product_id')::bigint, l ->> 'name', (l ->> 'quantity')::integer, (l ->> 'price')::integer from jsonb_array_elements(v_lines) l;

  return jsonb_build_object('reference', v_order.reference, 'total_ngn', v_order.total_ngn, 'bonus_ngn', v_order.bonus_ngn, 'payment_status', v_order.payment_status,
      'credit_used_ngn', v_order.credit_used_ngn, 'amount_due_ngn', v_order.amount_due_ngn);
end $$;

-- Approves an order held for review, or cancels any order that has not been paid for.
create or replace function public.resolve_review(p_reference text, p_approve boolean)
returns text language plpgsql set search_path = '' as $$
declare v_order public.orders;
begin
  select * into v_order from public.orders where reference = p_reference for update;
  if not found then raise exception 'Order % was not found.', p_reference; end if;
  if v_order.payment_status = 'PAYMENT_CONFIRMED' then raise exception 'Order % is already paid.', p_reference; end if;
  if v_order.order_status = 'CANCELLED' then raise exception 'Order % is already cancelled.', p_reference; end if;
  if p_approve and v_order.order_status = 'RECEIVED' then raise exception 'Order % does not need a review.', p_reference; end if;
  update public.orders set
    order_status = case when p_approve then 'RECEIVED' else 'CANCELLED' end,
    bonus_status = case when not p_approve and bonus_status = 'PENDING' then 'CANCELLED' else bonus_status end,
    credit_status = case when not p_approve and credit_status = 'RESERVED' then 'RETURNED' else credit_status end,
    tags = array_append(array_remove(tags, 'REVIEW_REQUIRED'), case when p_approve then 'REVIEWED' else 'CANCELLED' end)
  where id = v_order.id;
  return case when p_approve then 'RECEIVED' else 'CANCELLED' end;
end $$;

create or replace function public.confirm_payment(p_reference text)
returns jsonb language plpgsql set search_path = '' as $$
declare v_order public.orders; v_short text;
begin
  select * into v_order from public.orders where reference = p_reference for update;
  if not found then raise exception 'Order % was not found.', p_reference; end if;
  if v_order.payment_status = 'PAYMENT_CONFIRMED' then
    return jsonb_build_object('reference', v_order.reference, 'already_confirmed', true);
  end if;
  if v_order.order_status <> 'RECEIVED' then raise exception 'Order % must be reviewed before payment is confirmed. Its status is %.', p_reference, v_order.order_status; end if;

  perform 1 from public.products p join public.order_items i on i.product_id = p.id where i.order_id = v_order.id order by p.id for update of p;
  select string_agg(p.name, ', ') into v_short from public.products p join public.order_items i on i.product_id = p.id where i.order_id = v_order.id and p.stock < i.quantity;
  if v_short is not null then raise exception 'Not enough stock for: %.', v_short; end if;

  update public.products p set stock = p.stock - i.quantity from public.order_items i where i.order_id = v_order.id and i.product_id = p.id;
  update public.orders set payment_status = 'PAYMENT_CONFIRMED', payment_confirmed_at = now(), order_status = 'APPROVED',
    bonus_status = case when bonus_ngn > 0 then 'ACTIVE' else bonus_status end,
    credit_status = case when credit_status = 'RESERVED' then 'USED' else credit_status end,
    tags = array_replace(tags, 'PAYMENT_PENDING', 'PAYMENT_CONFIRMED')
  where id = v_order.id;
  return jsonb_build_object('reference', v_order.reference, 'already_confirmed', false);
end $$;

create or replace function public.daily_summary(p_day date default (now() at time zone 'Africa/Lagos')::date)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'day', p_day, 'orders', count(*), 'value_ngn', coalesce(sum(total_ngn), 0),
    'high_value_orders', count(*) filter (where 'HIGH_VALUE_ORDER' = any (tags)),
    'awaiting_payment', count(*) filter (where payment_status = 'PAYMENT_PENDING' and order_status <> 'CANCELLED'),
    'confirmed_value_ngn', coalesce(sum(amount_due_ngn) filter (where payment_status = 'PAYMENT_CONFIRMED'), 0),
    'pending_bonus_ngn', coalesce(sum(bonus_ngn) filter (where bonus_status = 'PENDING'), 0),
    'needs_review', count(*) filter (where order_status in ('UNDER_REVIEW', 'INCOMPLETE')))
  from public.orders where (created_at at time zone 'Africa/Lagos')::date = p_day
$$;

revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.place_order(uuid, text, text, text, jsonb, boolean) to anon, authenticated;
grant execute on function public.my_account() to authenticated;
grant execute on all functions in schema public to service_role;
