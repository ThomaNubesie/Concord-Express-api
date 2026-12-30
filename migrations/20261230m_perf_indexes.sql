-- Performance audit 2026-12-30: the 15-min / 5-min cron jobs and the reminder scheduler seq-scanned bookings (140k rows)
-- and trips on every run (1.2 s mean, up to 15 s). Small partial indexes on the rows they actually look for.
create index if not exists idx_bookings_pending_approval on public.bookings (trip_id) where approval_status = 'pending';
create index if not exists idx_trips_upcoming_departure  on public.trips (departure_at) where status = 'upcoming';
create index if not exists idx_bookings_open_unconfirmed on public.bookings (trip_id) where status in ('confirmed','active') and arrival_confirmed_at is null;
create index if not exists idx_ratings_ratee             on public.ratings (ratee_id, created_at desc);
