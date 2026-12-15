-- VoltEdge Electronics: tables and access rules
create table public.products (
  id          bigint generated always as identity primary key,
  slug        text not null unique,
  name        text not null unique,
  category    text not null,
  description text not null,
  price_ngn   integer not null check (price_ngn > 0),
  stock       integer not null default 0 check (stock >= 0),
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

create table public.customers (
  id         uuid primary key default gen_random_uuid(),
  email      text not null unique check (email = lower(email)),
  name       text not null,
  phone      text not null,
  created_at timestamptz not null default now()
);

create table public.orders (
  id                   uuid primary key default gen_random_uuid(),
  reference            text not null unique,
  request_id           uuid not null unique,          -- one per checkout, so a double click is one order
  customer_id          uuid references public.customers (id),
  customer_name        text,
  customer_email       text,
  customer_phone       text,
  total_ngn            bigint not null check (total_ngn > 0),
  bonus_ngn            bigint not null default 0 check (bonus_ngn >= 0),
  bonus_status         text not null check (bonus_status in ('NOT_ELIGIBLE', 'PENDING', 'ACTIVE', 'CANCELLED')),
  payment_status       text not null default 'PAYMENT_PENDING' check (payment_status in ('PAYMENT_PENDING', 'PAYMENT_CONFIRMED')),
  order_status         text not null check (order_status in ('RECEIVED', 'UNDER_REVIEW', 'INCOMPLETE', 'APPROVED', 'CANCELLED')),
  tags                 text[] not null default '{}',
  review_reasons       text[] not null default '{}',
  automation_status    text not null default 'WAITING' check (automation_status in ('WAITING', 'PROCESSING', 'DONE', 'FAILED')),
  automation_attempts  integer not null default 0,
  automation_claimed_at timestamptz,
  automation_error     text,
  email_sent_at        timestamptz,
  team_notified_at     timestamptz,
  created_at           timestamptz not null default now(),
  payment_confirmed_at timestamptz
);

create table public.order_items (
  id             bigint generated always as identity primary key,
  order_id       uuid not null references public.orders (id) on delete cascade,
  product_id     bigint not null references public.products (id),
  product_name   text not null,
  quantity       integer not null check (quantity between 1 and 99),
  unit_price_ngn integer not null check (unit_price_ngn > 0),
  line_total_ngn bigint generated always as (quantity::bigint * unit_price_ngn) stored,
  unique (order_id, product_id)
);

create index orders_customer_idx on public.orders (customer_id);
create index orders_email_time_idx on public.orders (customer_email, created_at desc);
create index orders_time_idx on public.orders (created_at desc);
create index orders_waiting_idx on public.orders (created_at) where automation_status <> 'DONE';
create index order_items_product_idx on public.order_items (product_id);

alter table public.products    enable row level security;
alter table public.customers   enable row level security;
alter table public.orders      enable row level security;
alter table public.order_items enable row level security;

-- The website may read active products. It has no access to anything else.
revoke all on public.products, public.customers, public.orders, public.order_items from anon, authenticated;
grant select on public.products to anon, authenticated;
grant all on public.products, public.customers, public.orders, public.order_items to service_role;
create policy "Anyone can see active products" on public.products
  for select to anon, authenticated using (active);
