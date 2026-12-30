-- In-house product analytics: a short list of key moments from the app.
-- No phone numbers, emails or names are stored (the API strips them).
create table if not exists public.app_events (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  name        text not null,
  user_id     uuid references public.users(id) on delete set null,
  device_id   text,
  platform    text,
  app_version text,
  props       jsonb not null default '{}'::jsonb
);
create index if not exists app_events_name_at on public.app_events (name, at desc);
create index if not exists app_events_device  on public.app_events (device_id, at);
create index if not exists app_events_user    on public.app_events (user_id, at) where user_id is not null;

alter table public.app_events enable row level security;
revoke all on public.app_events from anon, authenticated;

-- Daily counts per event (people = distinct devices).
create or replace view public.app_events_daily as
  select date_trunc('day', at)::date as day, name,
         count(*) as events, count(distinct device_id) as people
  from public.app_events group by 1, 2;
revoke all on public.app_events_daily from anon, authenticated;

-- Sign-up / sign-in funnel by day: how many devices reached each step.
create or replace view public.app_funnel_signin as
  select date_trunc('day', at)::date as day,
    count(distinct device_id) filter (where name = 'auth_open')        as opened,
    count(distinct device_id) filter (where name = 'auth_code_sent')   as code_sent,
    count(distinct device_id) filter (where name = 'auth_verified')    as verified,
    count(distinct device_id) filter (where name = 'auth_signup_done') as new_accounts
  from public.app_events group by 1;
revoke all on public.app_funnel_signin from anon, authenticated;

-- Driver checklist funnel (people who opened it, finished each step, started driving).
create or replace view public.app_funnel_driver as
  select date_trunc('week', at)::date as week,
    count(distinct device_id) filter (where name = 'dc_open')                                  as opened,
    count(distinct device_id) filter (where name = 'dc_step_done' and props->>'step' = 'identity') as identity,
    count(distinct device_id) filter (where name = 'dc_step_done' and props->>'step' = 'vehicle')  as vehicle,
    count(distinct device_id) filter (where name = 'dc_step_done' and props->>'step' = 'payout')   as payout,
    count(distinct device_id) filter (where name = 'dc_start_driving')                         as started
  from public.app_events group by 1;
revoke all on public.app_funnel_driver from anon, authenticated;
