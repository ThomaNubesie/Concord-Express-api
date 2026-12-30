-- Round-2 audit 2026-12-30 (approved by Thomas): FK indexes (deletes of stops/trips/users scanned 140k bookings),
-- driver trip list index, scheduled-job log cleanup, and notification preferences for the Settings switches.
create index if not exists idx_bookings_pickup_stop  on public.bookings (pickup_stop_id);
create index if not exists idx_bookings_dropoff_stop on public.bookings (dropoff_stop_id);
create index if not exists idx_bookings_sender       on public.bookings (sender_id) where sender_id is not null;
create index if not exists idx_ratings_rater         on public.ratings (rater_id);
create index if not exists idx_break_stops_trip      on public.break_stops (trip_id);
create index if not exists idx_packages_trip         on public.packages (trip_id);
create index if not exists idx_trips_driver_departure on public.trips (driver_id, departure_at desc);

delete from cron.job_run_details where end_time < now() - interval '7 days';
select cron.schedule('purge-cron-history', '15 4 * * *', $$delete from cron.job_run_details where end_time < now() - interval '7 days'$$);

-- Settings switches: one JSON object per user; a missing key means "on" (promotions default OFF: opt-in, CASL).
alter table public.users add column if not exists notification_prefs jsonb not null default '{}'::jsonb;
