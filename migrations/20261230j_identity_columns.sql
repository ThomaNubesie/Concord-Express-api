-- The face-scan (Stripe Identity) code wrote users.identity_session_id / identity_status / identity_verified,
-- but those columns never existed, so every save failed silently and no scan ever completed (found 2026-12-30).
alter table public.users
  add column if not exists identity_session_id text,
  add column if not exists identity_status     text,
  add column if not exists identity_verified   boolean not null default false,
  add column if not exists identity_verified_at timestamptz;
