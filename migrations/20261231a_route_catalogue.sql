-- Route catalogue: every served city pair (≤1000 km apart) with up to 3 driving
-- alternatives from Mapbox, and the served cities each alternative passes, in order.
create table if not exists public.route_catalogue (
  from_id     text not null,
  to_id       text not null,
  alt         smallint not null,            -- 0 = Mapbox's primary route
  km          integer not null,
  minutes     integer not null,
  via         text[] not null default '{}', -- served city ids passed, in driving order
  polyline6   text,                         -- route geometry (polyline, precision 6)
  built_at    timestamptz not null default now(),
  primary key (from_id, to_id, alt)
);
create index if not exists route_catalogue_via_gin on public.route_catalogue using gin (via);
alter table public.route_catalogue enable row level security;
revoke all on public.route_catalogue from anon, authenticated;

-- Towns on catalogued routes that we don't serve yet (from reverse geocoding samples).
create table if not exists public.route_unserved_towns (
  name        text not null,
  province    text not null,
  lat         double precision,
  lng         double precision,
  route_count integer not null default 0,
  sample_routes text[] not null default '{}',
  primary key (name, province)
);
alter table public.route_unserved_towns enable row level security;
revoke all on public.route_unserved_towns from anon, authenticated;
