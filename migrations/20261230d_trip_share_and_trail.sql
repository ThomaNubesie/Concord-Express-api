-- 1) Live-trip share links (public page /track/:token), expire after 24 h or at trip end.
create table if not exists public.trip_shares (
  token      text primary key,
  trip_id    uuid not null references public.trips(id) on delete cascade,
  created_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists trip_shares_trip on public.trip_shares (trip_id);
alter table public.trip_shares enable row level security;
revoke all on public.trip_shares from anon, authenticated;

-- 2) Route history for trip safety: one point every ~15 s / 40 m while a trip is live.
--    Kept 30 days, then deleted (no FK so a deleted trip doesn't erase a safety record early).
create table if not exists public.driver_location_trail (
  id        bigserial primary key,
  trip_id   uuid not null,
  driver_id uuid,
  lat       double precision not null,
  lng       double precision not null,
  speed     real,
  heading   real,
  at        timestamptz not null default now()
);
create index if not exists driver_location_trail_trip on public.driver_location_trail (trip_id, at);
alter table public.driver_location_trail enable row level security;
revoke all on public.driver_location_trail from anon, authenticated;

-- 3) Retention: daily at 03:30 UTC.
select cron.schedule('trip-trail-retention', '30 3 * * *', $$
  delete from public.driver_location_trail where at < now() - interval '30 days';
  delete from public.trip_shares where expires_at < now() - interval '1 day';
$$);
