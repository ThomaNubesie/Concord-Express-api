-- Driver subscription (2026-12-30, Thomas): $20 + tax per year (founding drivers $10 + tax), by Interac or card.
-- Unpaid/expired drivers can't post new trips (enforced for app 1.1.0+). The active period lives on
-- driver_profiles.fee_paid / fee_expires_at (existing columns); this table is the payment history and the
-- pending Interac references.
create table if not exists public.driver_subscription_payments (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references public.users(id) on delete cascade,
  method           text not null check (method in ('card', 'interac')),
  status           text not null default 'pending' check (status in ('pending', 'paid', 'cancelled')),
  subtotal_cents   int  not null,
  tax_cents        int  not null,
  total_cents      int  not null,
  province         text,
  founder          boolean not null default false,
  interac_reference text unique,
  stripe_payment_intent_id text,
  period_end       timestamptz,
  created_at       timestamptz not null default now(),
  paid_at          timestamptz
);
create index if not exists driver_sub_pay_user on public.driver_subscription_payments (user_id, created_at desc);
alter table public.driver_subscription_payments enable row level security;
revoke all on public.driver_subscription_payments from anon, authenticated;
