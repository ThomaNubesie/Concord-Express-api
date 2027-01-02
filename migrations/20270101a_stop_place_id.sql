-- Google place chosen by the driver for a stop (2027-01-01): lets passengers see the stop's photo and
-- exact spot. Nullable; existing stops are unchanged.
alter table public.pickup_stops  add column if not exists place_id text;
alter table public.dropoff_stops add column if not exists place_id text;
