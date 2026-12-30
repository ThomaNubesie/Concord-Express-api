-- Driver requirements (Thomas, 2026-12-30): 2015+ vehicle, safety certificate, insurance, vulnerable sector check,
-- driver's licence, registration — all uploaded and approved — plus the face scan (Stripe Identity, live selfie).
-- New drivers: before their first trip. Existing drivers: from app_config driver_docs_deadline (unset = not yet).

alter table public.driver_profiles
  add column if not exists safety_status  text default 'pending',
  add column if not exists safety_url     text,
  add column if not exists vsc_status     text default 'pending',
  add column if not exists vsc_url        text;

do $$
declare d text;
begin
  foreach d in array array['licence','insurance','registration','safety','vsc'] loop
    execute format('alter table public.driver_profiles add column if not exists %I date', d || '_expires_at');
    execute format('alter table public.driver_profiles add column if not exists %I text', d || '_note');
    execute format('alter table public.driver_profiles add column if not exists %I timestamptz', d || '_reviewed_at');
  end loop;
end $$;

-- Private bucket: files are only reachable through short-lived signed links made by the API.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('driver-docs', 'driver-docs', false, 10485760, array['image/jpeg','image/png','image/heic','image/webp','application/pdf'])
on conflict (id) do update set public = false;

create table if not exists public.driver_doc_reviews (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.users(id) on delete cascade,
  doc         text not null check (doc in ('licence','insurance','registration','safety','vsc')),
  action      text not null check (action in ('uploaded','approved','rejected')),
  note        text,
  expires_at  date,
  actor_id    uuid,
  created_at  timestamptz not null default now()
);
create index if not exists driver_doc_reviews_user on public.driver_doc_reviews (user_id, created_at desc);
alter table public.driver_doc_reviews enable row level security;
revoke all on public.driver_doc_reviews from anon, authenticated;

insert into public.app_config (key, value) values
  ('driver_docs_required_since', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')),
  ('driver_docs_deadline', '')
on conflict (key) do nothing;
